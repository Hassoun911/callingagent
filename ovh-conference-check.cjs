// Read-only provider checks for the Solutions conference; never print numbers or secrets.
// Run through docker exec -i -w /app/artifacts/api-server CONTAINER node - CALLER_ID SOLUTIONS_LINE
const twilio = require("twilio");
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN, {timeout:10000,autoRetry:false});
const [caller,line] = process.argv.slice(2);
async function check(label,fn) {
  try { console.log(label,JSON.stringify(await fn())); }
  catch(e) { console.log(label,JSON.stringify({status:e.status??null,code:e.code??null,name:e.name})); }
}
(async()=>{
  await check("line_owned",async()=>({found:(await client.incomingPhoneNumbers.list({phoneNumber:line,limit:1})).length>0}));
  await check("caller_verified",async()=>({found:(await client.outgoingCallerIds.list({phoneNumber:caller,limit:1})).some(x=>x.phoneNumber===caller)}));
  for(const country of ["CA","LB"]) await check("permission_"+country, async()=>({enabled:(await client.voice.v1.dialingPermissions.countries(country).fetch()).lowRiskNumbersEnabled}));
  await check("host_quote",async()=>{const p=await client.pricing.v2.voice.numbers(caller).fetch({originationNumber:line});return {iso:p.isoCountry,currency:p.priceUnit,prices:p.outboundCallPrices.map(x=>x.currentPrice)};});
  for(const country of ["CA","LB"]) await check("country_prices_"+country,async()=>{const p=await client.pricing.v2.voice.countries(country).fetch();return {currency:p.priceUnit,prices:p.outboundCallPrices.map(x=>({type:x.numberType,rate:x.currentPrice}))};});
})();
