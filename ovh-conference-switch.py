#!/usr/bin/env python3
"""Switch only CallingAgent production to the derived conference image.
Requires explicit quiet-window operator approval. No credentials are printed.
"""
import copy, fcntl, http.client, json, os, re, socket, subprocess, sys, time, urllib.parse, urllib.request

PROD = "callingagent-ovh-prod-candidate-20261224"
OLD = PROD + "-before-conference-20261229"
IMAGE = "callingagent-ovh-solutions-conference:ac46ff8"
REV = "ac46ff80c5668ee22bfdbfb23434d6e1660d3eac"
BASE_PREFIX = "sha256:a31cdc67191b"
EXPECTED = "sha256:c97693228e5d80333b19ab274b3ed9a24a6cf64c069812f2e2066f2ee7249642"
URL = "https://callingagent.ca"

def docker(*args):
    r = subprocess.run(["docker", *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=True)
    return r.stdout.strip()

def inspect(name):
    return json.loads(docker("inspect", name))[0]

def fetch(path):
    with urllib.request.urlopen(URL + path, timeout=9) as response:
        if response.status != 200:
            raise RuntimeError("Non-200 response")
        return response.read()

def exists(name):
    return subprocess.run(["docker", "inspect", "-f", "{{.Id}}", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0

class DockerSocket(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30)
        self.sock.connect("/var/run/docker.sock")

def create(name, payload):
    conn = DockerSocket("localhost", timeout=30)
    try:
        conn.request("POST", "/containers/create?name=" + urllib.parse.quote(name), body=json.dumps(payload), headers={"Content-Type": "application/json"})
        r = conn.getresponse()
        content = r.read()
        if r.status != 201:
            raise RuntimeError("Docker create failed (HTTP %d)" % r.status)
        return json.loads(content)["Id"]
    finally:
        conn.close()

def set_policy(name, policy):
    n = policy["Name"] or "no"
    if n == "on-failure" and policy.get("MaximumRetryCount"):
        n += ":" + str(policy["MaximumRetryCount"])
    docker("update", "--restart=" + n, name)

def asset_check(container):
    # Verify that the marker is actually served by the public site's proxy.
    filename = docker("exec", container, "sh", "-c",
        "grep -l 'Three-way conference' /app/artifacts/call-center/dist/public/assets/*.js | head -1")
    if not filename:
        raise RuntimeError("Conference asset missing")
    basename = filename.rsplit("/", 1)[-1]
    if not re.fullmatch(r"[A-Za-z0-9._-]+\.js", basename):
        raise RuntimeError("Invalid asset filename")
    if b"Three-way conference" not in fetch("/assets/" + basename):
        raise RuntimeError("Public conference asset not served")
    fetch("/api/healthz")
    fetch("/api/public-plans")

def main():
    if os.geteuid() != 0 or sys.argv[1:] != ["--approved-quiet-window"]:
        raise RuntimeError("Must explicitly authorize a quiet-window switch")
    lock = open("/run/lock/callingagent-conference-switch.lock", "w")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    old = inspect(PROD)
    new_image = inspect(IMAGE)
    if not old["Image"].startswith(BASE_PREFIX) or not old["State"]["Running"]:
        raise RuntimeError("Unexpected current production image/state")
    if new_image["Id"] != EXPECTED or new_image["Config"].get("Labels", {}).get("org.opencontainers.image.revision") != REV:
        raise RuntimeError("Unexpected built image")
    if exists(OLD):
        raise RuntimeError("Existing rollback container; refusing to overwrite")
    if old.get("Mounts"):
        raise RuntimeError("Production has mounts: manual review required")
    host = copy.deepcopy(old["HostConfig"])
    if host.get("AutoRemove") or host.get("Links") or host.get("VolumesFrom"):
        raise RuntimeError("Unexpected container configuration")
    networks = {}
    for name, net in old["NetworkSettings"]["Networks"].items():
        if any((net.get("IPAMConfig") or {}).values()) or net.get("Links"):
            raise RuntimeError("Static network configuration needs manual review")
        options = {}
        if net.get("Aliases"):
            options["Aliases"] = net["Aliases"]
        if net.get("DriverOpts"):
            options["DriverOpts"] = net["DriverOpts"]
        networks[name] = options
    if not networks:
        raise RuntimeError("No production network")
    config = copy.deepcopy(old["Config"])
    config["Image"] = IMAGE
    config["HostConfig"] = host
    config["NetworkingConfig"] = {"EndpointsConfig": networks}
    policy = copy.deepcopy(host["RestartPolicy"])
    # Read-only carrier check. Print only a generic result, never call details,
    # provider credentials or container environment.
    check = """const twilio=require('twilio'); (async()=>{const c=twilio(process.env.TWILIO_ACCOUNT_SID,process.env.TWILIO_AUTH_TOKEN,{timeout:10000,autoRetry:false});for(const status of ['queued','ringing','in-progress'])if((await c.calls.list({status,limit:1})).length)process.exit(2);})().catch(()=>process.exit(3));"""
    r = subprocess.run(["docker","exec","-w","/app/artifacts/api-server",PROD,"node","-e",check], stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    if r.returncode:
        raise RuntimeError("Twilio calls active or status could not be verified; no restart")
    fetch("/api/healthz")
    fetch("/api/public-plans")
    print("Preflight OK; caller activity check passed. Switching only production.", flush=True)
    replacement = None
    renamed = False
    try:
        set_policy(PROD, {"Name":"no"})
        docker("stop","-t","20",PROD)
        docker("rename",PROD,OLD)
        renamed = True
        replacement = create(PROD,config)
        docker("start",replacement)
        for _ in range(12):
            try:
                if inspect(PROD)["Image"] != new_image["Id"]:
                    raise RuntimeError("Unexpected active image")
                asset_check(PROD)
                print("CONFERENCE_LIVE: health, public plans and conference asset verified; old container retained stopped.",flush=True)
                return
            except Exception:
                time.sleep(5)
        raise RuntimeError("New service failed public verification")
    except BaseException:
        print("Switch failed; restoring the original container.",flush=True)
        if replacement is None and renamed and exists(PROD):
            maybe = inspect(PROD)
            if maybe["Image"] != new_image["Id"]:
                raise RuntimeError("Unexpected container acquired production name; manual rollback required")
            replacement = maybe["Id"]
        if replacement:
            subprocess.run(["docker","rm","-f",replacement],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        if renamed:
            docker("rename",OLD,PROD)
        set_policy(PROD,policy)
        if not inspect(PROD)["State"]["Running"]:
            docker("start",PROD)
        for _ in range(12):
            try:
                fetch("/api/healthz")
                fetch("/api/public-plans")
                print("ROLLBACK_OK: original service healthy.",flush=True)
                break
            except Exception:
                time.sleep(5)
        else:
            print("ROLLBACK_REQUIRES_OPERATOR_CHECK",flush=True)
        raise RuntimeError("Deployment rolled back") from None

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        # Do not print third-party errors or raw Docker config.
        print("CONFERENCE_SWITCH_STOPPED: " + (str(e) if isinstance(e, RuntimeError) else type(e).__name__),file=sys.stderr)
        sys.exit(1)
