# Facebook Ads connector (per company)

Each Field Pro company connects its own Facebook Ads account inside the Ads
section, or creates one. The company signs in with Facebook (Facebook Login
for Business), picks or creates an ad account, and the Ads surfaces
(performance, suggestions, paused drafts, lead intake) read that company's
data. Tokens are sealed server-side with AES-256-GCM and never reach the
browser. Nothing spends without the company's explicit approval stating
the daily budget.

## Owner setup (one time, deployment owner)

1. Register a Meta developer app at developers.facebook.com (type:
   Business) and add the **Facebook Login for Business** product.
2. Add this exact redirect URI to the app's valid OAuth redirect URIs:
   `https://<your-api-origin>/v1/ads/connector/callback`
3. Request the `ads_read`, `ads_management` and `business_management`
   permissions. Meta app review may apply before other companies can
   connect; while the app is in development mode only app-role users can
   complete the flow.
4. Put these into the API service environment (Render), never in chat or
   code:
   - `META_APP_ID` — the Meta app id
   - `META_APP_SECRET` — the Meta app secret
   - `META_OAUTH_REDIRECT_URI` — the exact redirect URI from step 2
   - `STORAGE_ENCRYPTION_KEY` — must already be set (32-byte base64); the
     connector refuses to store tokens without it
   - `WEB_APP_ORIGIN` (optional) — where the browser lands after Meta
     sign-in, e.g. `https://curb-connect-web.onrender.com`
5. Restart the API. The Ads section then shows **Not connected** with a
   **Connect with Facebook** button instead of "Meta app not configured
   yet".

## Company connect flow

1. In Field Pro → **Ads**, click **Connect with Facebook**.
2. Sign in with the Facebook account that manages the company's ads and
   approve the requested permissions.
3. Back in Field Pro, pick the ad account from the list Meta returns, or
   create one (business name, currency, timezone). If Meta does not allow
   API creation for the account, Field Pro links to Meta's own creation
   screens and the new account can be picked here afterwards.
4. Add a payment method on Meta's own screens (linked from Field Pro).
   Field Pro never sees card data.
5. Performance figures now read from the selected account exactly as Meta
   returns them. Drafts stay paused; activation is a separate approval
   that states the daily budget.

## Connection states

- `not_configured` — the deployment has no Meta app yet (owner steps above).
- `not_connected` — configured; this company has not signed in.
- `no_ad_account` — signed in; no ad account selected yet.
- `connected` — signed in with a selected ad account.
- `token_expired` — Meta access expired; sign in again (selection kept).
- `revoked` — the company disconnected; the stored token was destroyed.

## Honest limits

- Creating an ad account through the API needs a Meta business the
  sign-in manages with the right permissions; otherwise Field Pro walks
  the company through Meta's own screens.
- A payment method can only be added on Meta's screens.
- Figures are shown exactly as Meta returns them; anything Meta does not
  return stays "Not returned" — never estimated.
- Disconnecting destroys the stored token in Field Pro; it does not
  remove the app from the company's Facebook settings (the company can do
  that in Meta Accounts Center).
