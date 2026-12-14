/**
 * Point the phone number's inbound voice webhook at your tunnel.
 *   node scripts/set-webhook.js
 * Requires: .env with HOSTNAME, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
 */
import 'dotenv/config';
import twilio from 'twilio';

const sid = process.env.TWILIO_ACCOUNT_SID;
const token = process.env.TWILIO_AUTH_TOKEN;
const host = (process.env.HOSTNAME || '').trim();

if (!host) { console.error('HOSTNAME empty — cannot build webhook URL.'); process.exit(1); }
if (!sid || !token) { console.error('Missing Twilio credentials.'); process.exit(1); }

const client = twilio(sid, token);
const base = `https://${host}`;
const twimlUrl = `${base}/twiml`;

const numbers = await client.incomingPhoneNumbers.list({ limit: 20 });
if (!numbers.length) { console.error('No numbers on this account.'); process.exit(1); }

for (const n of numbers) {
  const updated = await client.incomingPhoneNumbers(n.sid).update({
    voiceUrl: twimlUrl,
    voiceMethod: 'POST',
    voiceFallbackUrl: twimlUrl,
    voiceFallbackMethod: 'POST',
    statusCallback: `${base}/call-status`,
    statusCallbackMethod: 'POST',
  });
  console.log(`✓ ${updated.phoneNumber}`);
  console.log(`    A call comes in : ${updated.voiceUrl} (${updated.voiceMethod})`);
  console.log(`    Primary fails   : ${updated.voiceFallbackUrl} (${updated.voiceFallbackMethod})`);
  console.log(`    Status callback : ${updated.statusCallback}`);
}
