// One-time setup: registers the /ask slash command for your Discord application.
//   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... npm run discord:register
const appId = process.env.DISCORD_APP_ID;
const token = process.env.DISCORD_BOT_TOKEN;
if (!appId || !token) {
  console.error('Set DISCORD_APP_ID and DISCORD_BOT_TOKEN first.');
  process.exit(1);
}

const res = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', Authorization: `Bot ${token}` },
  body: JSON.stringify([
    {
      name: 'ask',
      description: 'Ask the store assistant a question',
      options: [{ type: 3, name: 'question', description: 'Your question', required: true }],
    },
  ]),
});
console.log(res.ok ? 'Registered /ask.' : `Discord said ${res.status}: ${await res.text()}`);
