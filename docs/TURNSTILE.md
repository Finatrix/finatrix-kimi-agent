# Bot check (Cloudflare Turnstile): activation

## State

The code is in place and **dormant**: with no `VITE_TURNSTILE_SITE_KEY` there is no
widget and no token. Supabase captcha protection is **off** and nothing in this
repository turns it on.

**Nothing is protected until step 5.** Bots call Supabase directly, so only
Supabase refusing a request without a valid token stops them. Steps 1 to 4 get the
website and the apps ready for that.

| | |
|---|---|
| Widget | `FinatriX auth`, Managed mode, hostname `finatrix.co` |
| Site key (public) | `0x4AAAAAAGYS1b7x4ck6k5ZP` |
| Secret key | Cloudflare dashboard → Turnstile → FinatriX auth. It goes into Supabase only. Never into this repository, a `.env` file or GitHub. |

Do not add `localhost` to the widget. The apps pass the check through
`https://finatrix.co/turnstile-frame`. For local work use Cloudflare's test site
key `1x00000000000000000000AA`.

## What enforcement affects

Supabase captcha protection is one switch for **every client**. It cannot be
limited to the website or to signup.

| With the switch on, a build **without** the site key | |
|---|---|
| Email sign-up, email **sign-in**, password reset, resend verification | **Fail**, showing "captcha protection: request disallowed" |
| Already signed-in sessions | Keep working |
| Google and Apple sign-in | Keep working |

Every app build made before the key was in `.env` is such a build, including iOS
2.0.0 (14), Android 2.0.0 (13) and all 1.x installs.

## Activation order

1. **Website.** GitHub → Settings → Secrets and variables → Actions → **Variables**
   → add `VITE_TURNSTILE_SITE_KEY` with the site key. Then Actions → Deploy → Run
   workflow.
2. **Check the website.** `/signup`, `/login` and `/reset-password` (opened
   directly) show the check and it succeeds. Sign in, and request a reset link.
3. **Apps.** Add the same line to the `.env` used for release builds. Before
   submitting, check the App Store privacy answers and Play Data safety against the
   "Bot check" section of the privacy policy. Then on a **real iPhone and a real
   Android phone**:
   - the check appears and succeeds, in light and dark;
   - opening a sign-in screen does **not** open an external browser;
   - sign up, sign in, reset and resend work;
   - the App Review demo account signs in.

   Release both apps.
4. **Wait.** There is no forced-update mechanism. Watch usage by version (App Store
   Connect → Analytics; Play Console → Statistics) until you accept that whoever is
   still on an older build loses the four email actions until they update. Do not
   turn enforcement on while an older build is the one in the stores or in review.
5. **Enforce.** [Supabase → Authentication → Attack Protection](https://supabase.com/dashboard/project/uspbsgbggurggsfsontq/auth/protection)
   → enable CAPTCHA protection → provider **Turnstile** → paste the secret key →
   Save.
6. **Verify** at once: sign in on the website and in both apps, and request a reset
   link. `scripts/verify-search.ts` signs in with a password and no token, so it no
   longer works against production.

## Roll back

- **Sign-in trouble after step 5:** turn CAPTCHA protection off in Supabase. Every
  build works again immediately; no release is needed.
- **Remove the widget from the website:** delete the GitHub variable and run Deploy.
- Installed apps keep showing the widget until a build without the key replaces
  them. With enforcement off it never blocks them.

## How it works

`CaptchaCheck` embeds `/turnstile-frame`, the only page whose policy allows
Cloudflare's script, and receives the token by `postMessage`. A submit waits up to
8 seconds for a check that is still running, then sends the request without a token
and lets Supabase decide. The token goes with `signUp`, `signInWithPassword`,
`resetPasswordForEmail` and `resend`.
