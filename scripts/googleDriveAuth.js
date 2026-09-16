/**
 * One-time helper: mints the Google Drive refresh token for the account that
 * receives the nightly backups. Adapted from the reference project.
 *
 * Once, in https://console.cloud.google.com, signed in as the backup account:
 *   1. Create a project and enable the Google Drive API.
 *   2. OAuth consent screen → External → set Publishing status to "In
 *      production" (a token minted in "Testing" expires after 7 days; the
 *      drive.file scope needs no verification).
 *   3. Credentials → OAuth client ID → Desktop app. Copy the ID and secret.
 *
 * Then:
 *   GOOGLE_DRIVE_CLIENT_ID=... GOOGLE_DRIVE_CLIENT_SECRET=... node scripts/googleDriveAuth.js
 *
 * Open the printed URL, approve as the backup account, and put the three
 * printed values in the API's environment on Render.
 */
import http from "node:http";
import dotenv from "dotenv";

dotenv.config();

const CLIENT_ID = process.env.GOOGLE_DRIVE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_DRIVE_CLIENT_SECRET;
const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("Set GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET first. See the comment at the top of this file.");
  process.exit(1);
}

const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: CLIENT_ID,
  redirect_uri: REDIRECT_URI,
  response_type: "code",
  scope: "https://www.googleapis.com/auth/drive.file",
  access_type: "offline",
  prompt: "consent",
})}`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT_URI);
  if (url.pathname !== "/callback") return res.end();
  const code = url.searchParams.get("code");
  if (!code) return res.end("No code in the callback. Close this tab and try again.");
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: REDIRECT_URI, grant_type: "authorization_code" }),
    });
    const tokens = await tokenRes.json();
    if (!tokens.refresh_token) throw new Error(JSON.stringify(tokens));
    res.end("Authorised. Return to the terminal. You can close this tab.");
    console.log("\nAdd these to the API environment on Render:\n");
    console.log(`GOOGLE_DRIVE_CLIENT_ID=${CLIENT_ID}`);
    console.log(`GOOGLE_DRIVE_CLIENT_SECRET=${CLIENT_SECRET}`);
    console.log(`GOOGLE_DRIVE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
  } catch (err) {
    res.end("Token exchange failed — see the terminal.");
    console.error("Token exchange failed:", err.message);
  } finally {
    server.close();
  }
});

// IPv4 loopback explicitly: a bare listen can bind IPv6-only on Windows.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`\nOpen this URL and sign in as the backup account:\n\n${authUrl}\n`);
});
