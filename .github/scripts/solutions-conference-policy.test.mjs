import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConferencePhone, normalizeCallerId, collectCallerIds, parseSecondCountry, hasConferenceAccess, canDialNext, terminalCall, rateAccepted, destinationCountryMatches, pricingRegionMatches, finishedConference, distinctConferenceTargets, automaticLegCallerId, nextAutomaticAction, digitAuthorizesThird, PROMPT_GRACE_MS, MAX_SECONDS, MAX_CANADIAN_ATTEMPTS } from '../../artifacts/api-server/src/lib/solutions-conference-policy.ts';

test('Canadian geographical numbers only', () => {
  assert.equal(normalizeConferencePhone('(226) 555-0100','CA'),'+12265550100');
  assert.equal(normalizeConferencePhone('+1 514 555 0100','CA'),'+15145550100');
  assert.equal(normalizeConferencePhone('15145550100','CA'),'+15145550100');
  assert.equal(normalizeConferencePhone('+1 819 555 0100','CA'),'+18195550100');
  for(const invalid of ['+12125550100','+19005550100','+18005550100','911','+12265550100;ext=1','client:host','+96171555000']) assert.equal(normalizeConferencePhone(invalid,'CA'),null);
});
test('Lebanese local and international formats', () => {
  assert.equal(normalizeConferencePhone('+961 71 555 000','LB'),'+96171555000');
  assert.equal(normalizeConferencePhone('00961 1 555 000','LB'),'+9611555000');
  assert.equal(normalizeConferencePhone('71 555 000','LB'),'+96171555000');
  assert.equal(normalizeConferencePhone('01 555 000','LB'),'+9611555000');
  assert.equal(normalizeConferencePhone('1 555 000','LB'),'+9611555000');
  for(const invalid of ['7155','+961071555000','+12265550100','+961','sip:xxx']) assert.equal(normalizeConferencePhone(invalid,'LB'),null);
});
test('restricted to Solutions system administrators', () => {
  assert.equal(hasConferenceAccess('super_admin',3),true);
  for(const role of ['company_admin','company_user','company_read_only',undefined]) assert.equal(hasConferenceAccess(role,3),false);
  assert.equal(hasConferenceAccess('super_admin',4),false);
});
test('Lebanon cannot be dialed until host is in conference', () => {
  assert.equal(canDialNext('lebanon',{host:false,lebanon:false,canada:false}),false);
  assert.equal(canDialNext('lebanon',{host:true,lebanon:false,canada:false}),true);
  assert.equal(canDialNext('lebanon',{host:true,lebanon:true,canada:false}),false);
});
test('Canada cannot be dialed until both other participants are connected', () => {
  for(const state of [{host:false,lebanon:true,canada:false},{host:true,lebanon:false,canada:false},{host:true,lebanon:true,canada:true}]) assert.equal(canDialNext('canada',state),false);
  assert.equal(canDialNext('canada',{host:true,lebanon:true,canada:false}),true);
});
test('terminal call states and pilot limits', () => {
  for(const status of ['completed','busy','no-answer','failed','canceled']) assert.equal(terminalCall(status),true);
  for(const status of ['queued','ringing','in-progress','connected']) assert.equal(terminalCall(status),false);
  assert.equal(MAX_SECONDS,1800);assert.equal(MAX_CANADIAN_ATTEMPTS,3);
});

test('requires an explicit current rate acceptance, and caps expensive legs', () => {
  assert.equal(rateAccepted(0.3718,0.3718),true);
  assert.equal(rateAccepted(0.3719,0.3718),false);
  assert.equal(rateAccepted(0.6,0.6),false);
  assert.equal(rateAccepted(0.014,undefined),false);
  assert.equal(rateAccepted(0.014,"0.014"),false);
});

test('Canadian numbers may use US pricing region only with confirmed CA lookup', () => {
  assert.equal(pricingRegionMatches('CA','CA','US'),true);
  assert.equal(pricingRegionMatches('CA','CA','CA'),true);
  assert.equal(pricingRegionMatches('CA','US','US'),false);
  assert.equal(pricingRegionMatches('CA','LB','US'),false);
  assert.equal(pricingRegionMatches('LB','LB','LB'),true);
  assert.equal(pricingRegionMatches('LB','LB','US'),false);
});

test('finished callback resets only when every leg is definitive and no conference remains', () => {
  const alone={host:'completed',lebanon:'not-called',canada:'not-called'};
  assert.equal(finishedConference(alone,false,false),true);
  assert.equal(finishedConference(alone,true,false),false);
  assert.equal(finishedConference(alone,false,true),false);
  assert.equal(finishedConference({...alone,host:'unconfirmed'},false,false),false);
  assert.equal(finishedConference({...alone,lebanon:'connected'},false,false),false);
  assert.equal(finishedConference({...alone,lebanon:'ringing'},false,false),false);
  assert.equal(finishedConference({...alone,host:'no-answer',lebanon:'completed',canada:'failed'},false,false),true);
});

test("automated targets may use the caller ID for the host but never for the third participant",()=>{
  const h="+12265550100",l="+12265550101",lb="+96171555000",ca="+15145550100";
  assert.equal(distinctConferenceTargets(h,l,h,lb,ca),true);
  assert.equal(distinctConferenceTargets(l,l,h,lb,ca),false);
  assert.equal(distinctConferenceTargets(h,l,h,lb,h),false);
  assert.equal(distinctConferenceTargets(h,l,h,lb,l),false);
  assert.equal(distinctConferenceTargets(h,l,"+12265550102",lb,"+12265550102"),false);
  assert.equal(distinctConferenceTargets(h,l,lb,lb,ca),true);
  assert.equal(distinctConferenceTargets(h,l,lb,h,ca),false);
  assert.equal(distinctConferenceTargets(h,l,lb,l,ca),false);
  assert.equal(distinctConferenceTargets(h,l,lb,lb,lb),false);
});
test("second participant may be selected caller ID but is dialed from Solutions, while third shows chosen verified ID",()=>{
  const line="+12265550101",second="+15195550102",third="+15195550103",other="+12265550100";
  assert.equal(automaticLegCallerId("lebanon",second,line,second),line);
  assert.equal(automaticLegCallerId("lebanon",second,line,other),other);
  assert.equal(automaticLegCallerId("canada",third,line,second),second);
});
test("automatic sequence waits for each connected leg and exact press 1",()=>{
  const none={host:false,lebanon:false,canada:false},host={...none,host:true},both={...host,lebanon:true};
  assert.equal(nextAutomaticAction("waiting-host",none,undefined,0,false),"wait");
  assert.equal(nextAutomaticAction("waiting-host",host,undefined,0,false),"dial-lebanon");
  assert.equal(nextAutomaticAction("dialing-lebanon",host,undefined,0,false),"wait");
  assert.equal(nextAutomaticAction("waiting-lebanon",host,0,100000,false),"wait");
  assert.equal(nextAutomaticAction("waiting-lebanon",both,100,100+PROMPT_GRACE_MS-1,false),"wait");
  assert.equal(nextAutomaticAction("waiting-lebanon",both,100,100+PROMPT_GRACE_MS,false),"prompt");
  assert.equal(nextAutomaticAction("prompt-issued",both,0,100000,true),"wait");
  assert.equal(nextAutomaticAction("returning",{...both,host:false},0,100000,true),"wait");
  assert.equal(nextAutomaticAction("returning",both,0,100000,false),"pause");
  assert.equal(nextAutomaticAction("returning",both,0,100000,true),"dial-canada");
  for(const stage of ["paused","dialing-canada","waiting-canada","connected","error"])
    assert.equal(nextAutomaticAction(stage,both,0,100000,true),"wait");
  for(const digit of ["2","","0","11",1,null,undefined])assert.equal(digitAuthorizesThird(digit),false);
  assert.equal(digitAuthorizesThird("1"),true);
});

test("second slot accepts explicit Lebanon, Canada or US; old clients default to Lebanon",()=>{
  assert.equal(parseSecondCountry(undefined),"LB");
  for(const x of ["LB","CA","US"])assert.equal(parseSecondCountry(x),x);
  for(const x of ["GB","",null,"us",123])assert.equal(parseSecondCountry(x),null);
  assert.equal(normalizeConferencePhone("2125550100","US"),"+12125550100");
  assert.equal(normalizeConferencePhone("1 212 555 0100","US"),"+12125550100");
  assert.equal(normalizeConferencePhone("2125550100","CA"),null);
  assert.equal(normalizeConferencePhone("+96171555000","US"),null);
  assert.equal(pricingRegionMatches("US","US","US"),true);
  assert.equal(pricingRegionMatches("US","CA","US"),false);
  assert.equal(pricingRegionMatches("US","GB","US"),false);
  assert.equal(pricingRegionMatches("US","US","CA"),false);
});
test("caller ID syntax is separate from destination rules",()=>{
  assert.equal(normalizeCallerId("212 555 0100"),"+12125550100");
  assert.equal(normalizeCallerId("+1 800 555 0100"),"+18005550100");
  assert.equal(normalizeCallerId("+44 20 7946 0958"),"+442079460958");
  for(const x of ["",null,"911","sip:x","+12265550100;ext=1","++12265550100","+0123456789","+1234567890123456"])assert.equal(normalizeCallerId(x),null);
});
test("inventory authorizes only exact account-owned voice or verified IDs, deduplicated",()=>{
  const account="AC-test", rec=(phoneNumber,extra={})=>({phoneNumber,accountSid:account,capabilities:{voice:true},friendlyName:"Test",...extra});
  const owned=[rec("+12265550100"),rec("+12125550100"),rec("+18005550100",{capabilities:{voice:false}}),rec("+15145550100",{accountSid:"AC-other"}),rec("2265550101")];
  const verified=[rec("+12265550100"),rec("+442079460958"),rec("+15145550100",{accountSid:"AC-other"}),rec("not a number")];
  const rows=collectCallerIds(owned,verified,account);
  assert.deepEqual(rows.map(x=>[x.number,x.kind]),[["+12125550100","owned"],["+12265550100","owned"],["+442079460958","verified"]]);
  assert.equal(rows.some(x=>x.number==="+18005550100"),false);
  assert.equal(rows.some(x=>x.number==="+15145550100"),false);
});


test("third leg accepts all standard NANP toll-free prefixes without loosening the callback", () => {
  for (const prefix of ["800","833","844","855","866","877","888"]) {
    const local = prefix + "5550100", full = "+1" + local;
    assert.equal(normalizeConferencePhone(local,"CA",true),full);
    assert.equal(normalizeConferencePhone(full,"CA",true),full);
    assert.equal(normalizeConferencePhone(local,"CA"),null);
    for (const country of ["CA","US"]) {
      assert.equal(destinationCountryMatches("CA",country,full),true);
      assert.equal(pricingRegionMatches("CA",country,"US",full),true);
      assert.equal(pricingRegionMatches("CA",country,"CA",full),true);
    }
    assert.equal(destinationCountryMatches("CA","GB",full),false);
    assert.equal(pricingRegionMatches("CA","US","GB",full),false);
    assert.equal(destinationCountryMatches("CA","US"),false);
  }
  for (const bad of ["9005550100","2125550100","8225550100","8551550100","8555550100;ext=1"])
    assert.equal(normalizeConferencePhone(bad,"CA",true),null);
  assert.equal(destinationCountryMatches("CA","US","+12265550100"),false);
  assert.equal(pricingRegionMatches("CA","US","US","+12265550100"),false);
});
