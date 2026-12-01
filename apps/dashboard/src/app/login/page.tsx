import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import { auth, isDevLoginEnabled, isGoogleEnabled, signIn } from "@/auth";

export const runtime = "nodejs";

/**
 * Sign-in page. Google Workspace SSO is the real path (spec §5); the dev-login
 * form appears only when DEV_LOGIN_ENABLED=true, letting the demo proceed
 * without waiting on SSO approval.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await auth();
  if (session?.user?.id) redirect("/timeline");
  const { error } = await searchParams;

  async function googleSignIn() {
    "use server";
    try {
      await signIn("google", { redirectTo: "/timeline" });
    } catch (err) {
      // signIn throws NEXT_REDIRECT on success (re-throw it); an AuthError means
      // the attempt failed — surface it as a message instead of a crash.
      if (err instanceof AuthError) redirect(`/login?error=${err.type}`);
      throw err;
    }
  }

  async function devSignIn(formData: FormData) {
    "use server";
    const email = String(formData.get("email") ?? "");
    try {
      await signIn("dev-login", { email, redirectTo: "/timeline" });
    } catch (err) {
      if (err instanceof AuthError) redirect(`/login?error=${err.type}`);
      throw err;
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <picture>
          <source srcSet="/logo.webp" type="image/webp" />
          <img src="/logo.png" width={36} height={36} alt="" />
        </picture>
        <h1>Sign in to MnlDevTelemetry</h1>
        <p className="muted" style={{ margin: "0 0 16px" }}>
          See your timeline and time drafts.
        </p>

        {error ? (
          <p className="callout bad" style={{ marginBottom: 14 }}>
            Sign-in failed. Please try again.
          </p>
        ) : null}

        {isGoogleEnabled ? (
          <form action={googleSignIn}>
            <button className="btn block" type="submit">
              Continue with Google
            </button>
          </form>
        ) : null}

        {isGoogleEnabled && isDevLoginEnabled ? (
          <div className="auth-divider">or</div>
        ) : null}

        {isDevLoginEnabled ? (
          <form action={devSignIn}>
            <label className="field">
              <span>Dev login email</span>
              <input type="email" name="email" placeholder="you@company.com" required />
            </label>
            <button className="btn secondary block" type="submit">
              Dev sign-in
            </button>
            <p className="toolbar-note" style={{ marginTop: 10 }}>
              Dev login signs in existing users only. No password.
            </p>
          </form>
        ) : null}

        {!isGoogleEnabled && !isDevLoginEnabled ? (
          <p className="callout">
            No sign-in method is configured. Set <code>AUTH_GOOGLE_ID</code> /{" "}
            <code>AUTH_GOOGLE_SECRET</code>, or <code>DEV_LOGIN_ENABLED=true</code>{" "}
            for local development.
          </p>
        ) : null}
      </div>
    </div>
  );
}
