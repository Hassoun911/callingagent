import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConferencePhone, hasConferenceAccess, canDialNext, terminalCall, rateAccepted, pricingRegionMatches, finishedConference, MAX_SECONDS, MAX_CANADIAN_ATTEMPTS } from '../../artifacts/api-server/src/lib/solutions-conference-policy.ts';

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
