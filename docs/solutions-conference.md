# Solutions three-way conference (pilot)

A dedicated feature for company ID 3 / existing Twilio line ID 1, system administrators only. No purchase or line provisioning, AI routing changes, recordings, or public callback endpoints. The selected caller ID is not committed to source code.

## Activation
1. In the existing Twilio account, verify ownership of the intended personal Canadian caller ID under Phone Numbers → Manage → Verified Caller IDs. The owner must complete Twilio's verification call/code. The conference service checks the exact number through the provider API and rejects unverified IDs, with no silent fallback.
2. Check Programmable Voice geographic permissions for Canadian and Lebanese voice destinations and account-specific pricing. Do not enable unrelated countries.
3. On OVH, build the exact derivative of the existing production image with `ovh-conference-prepare.sh`. After confirming a quiet maintenance window (no calls/campaigns), use the guarded `ovh-conference-switch.py` script with explicit approval. It preserves the original stopped container for rollback. Do not resume the retired Render service. Set `SOLUTIONS_CONFERENCE_ENABLED=false` to disable starting/dialing; status and hangup remain available. Even when enabled, the API requires verified caller ID, Canada and Lebanon low-risk geographic permission, verified destination pricing and a separate confirmation for each paid call.
4. In Solutions company detail, open Three-way conference. Enter and check the desired caller ID; give your own callback number. Answer the call and confirm in the dashboard. Then dial Lebanon. Confirm you are speaking with Lebanon before dialing Canada. The Canadian or North American toll-free third call joins the existing conference when answered, while the other two stay connected. Inform all parties that others are on the call. End Canada only or end the whole conference.

## Safeguards
- Uses existing active line, verifies the line in Twilio and checks any alternate caller ID via verified outgoing IDs.
- Host call originates from the Solutions line (to avoid a confusing self-call); external participants use the selected verified caller ID. International caller-ID presentation is not guaranteed.
- Server enforces host and Lebanon membership before dialing Canada; confirmation is still necessary because carriers cannot guarantee human answer.
- Maximum three simultaneous parties, one open session, 30-minute initial pilot, three attempts at adding Canada. Provider calls have individual maximum call durations. All paid dial operations require explicit confirmation. The destination quote uses the live Twilio pricing API; the server verifies the destination country and refuses rates over USD $0.50/minute. Conference fees are additional. Published rates are estimates.
- An additive single-row Postgres table `ca_solutions_conference` persists the current session; a database advisory lock serializes changes. A reservation is saved before dialing. If the provider times out without a definitive result, no automatic retry occurs; known legs can be ended. An administrator must inspect and reconcile the uncertain request in Twilio before clearing the reservation. Do not clear it until every related call is confirmed ended.
- Calls appear in the Twilio console. This pilot does not post them to the existing AI call log/billing ledger; Twilio remains the source of truth for actual usage and charges.

## Live acceptance (requires approval/owned test phones)
Confirm verify-check correctly rejects an unverified ID, host callback, Lebanon audio, Canada audio on answer, display of verified caller ID on the Canadian handset, Canadian disconnect without disconnecting Lebanon, and all legs terminated after end/host hangup. Confirm current AI incoming routing is unchanged. No billable live calls are made by the automated tests.

The third participant accepts Canadian geographic numbers or standard North American toll-free prefixes (800, 833, 844, 855, 866, 877, 888). Toll-free numbers can resolve to Canada or the US in Twilio; Basic Lookup must still report a valid number in one of those countries, and the destination-specific USD pricing and consent checks remain mandatory. The callback remains Canadian geographic only. Toll-free reachability is carrier-dependent.
