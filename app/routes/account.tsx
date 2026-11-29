import { Form, useActionData } from "react-router";
import { AddPasskey } from "~/components/passkey";
import { ApplicationShell, Card, Field } from "~/components/ui";
import { span } from "~/concepts/hook-review";
import {
  changeConsolePassword,
  requireConsoleActor,
  requireConsoleCredentials,
  requireSameOriginAction,
} from "~/console/context.server";
import type { Route } from "./+types/account";

/**
 * The signed-in person's own account. A member who joined with Google sets a
 * password here, so /login works for them too; one who has a password
 * changes it with the current one. ADR-0016, amendment of 2026-10-29.
 */

export async function loader({ context, request }: Route.LoaderArgs) {
  const credentials = await requireConsoleCredentials(context, request);
  const actor = await requireConsoleActor(context, request);
  const [{ record, hasPassword }, onboarding, passkeys] = await Promise.all([
    credentials.account(),
    actor.store.onboarding.read(),
    actor.store.passkeys.list(),
  ]);
  const now = Math.floor(Date.now() / 1000);
  return {
    email: record?.email ?? null,
    owner: record?.role !== "member",
    hasPassword,
    onboarding,
    passkeys: passkeys.map((passkey) => ({
      credentialId: passkey.credentialId,
      name: passkey.name,
      added: `${span(now - passkey.createdAt)} ago`,
      addedAt: new Date(passkey.createdAt * 1000).toISOString(),
      lastUsed:
        passkey.lastUsedAt === null
          ? "never used"
          : `last used ${span(now - passkey.lastUsedAt)} ago`,
    })),
  };
}

export async function action({ context, request }: Route.ActionArgs) {
  requireSameOriginAction(request);
  const form = await request.formData();
  if (form.get("intent") === "remove-passkey") {
    // Removing a passkey only takes away what can approve (ADR-0023).
    const actor = await requireConsoleActor(context, request);
    const removed = await actor.store.passkeys.remove(
      String(form.get("credential") ?? ""),
    );
    return removed
      ? { passkeyRemoved: true as const }
      : { passkeyError: "That passkey was already removed." };
  }
  const result = await changeConsolePassword(context, request, {
    current: String(form.get("current_password") ?? ""),
    next: String(form.get("password") ?? ""),
    confirm: String(form.get("confirm_password") ?? ""),
  });
  return result.ok ? { saved: true as const } : { error: result.error };
}

export default function Account({ loaderData }: Route.ComponentProps) {
  const { email, owner, hasPassword, onboarding, passkeys } = loaderData;
  const actionData = useActionData<typeof action>();
  return (
    <ApplicationShell
      lede={email ? `Signed in as ${email}.` : undefined}
      title="Account"
    >
      <Card className="editor">
        <h2 id="passkeys" tabIndex={-1}>
          Passkeys
        </h2>
        <p className="muted">
          A passkey approves the commands your hooks run, so a browser an agent
          drives cannot approve them with your session alone.{" "}
          {passkeys.length === 0
            ? "Your first passkey needs a sign-in less than 5 minutes old; after that, adding one asks for an existing passkey first."
            : "Adding another asks for one of these first."}
        </p>
        {passkeys.length ? (
          <ul className="passkey-list">
            {passkeys.map((passkey) => (
              <li className="row" key={passkey.credentialId}>
                <span>
                  <strong>{passkey.name}</strong>{" "}
                  <span className="muted">
                    added{" "}
                    <time dateTime={passkey.addedAt}>{passkey.added}</time>,{" "}
                    {passkey.lastUsed}
                  </span>
                </span>
                <Form method="post" preventScrollReset>
                  <input name="intent" type="hidden" value="remove-passkey" />
                  <input
                    name="credential"
                    type="hidden"
                    value={passkey.credentialId}
                  />
                  <button className="ghost small" type="submit">
                    Remove {passkey.name}
                  </button>
                </Form>
              </li>
            ))}
          </ul>
        ) : null}
        {actionData && "passkeyRemoved" in actionData ? (
          <p role="status">Passkey removed.</p>
        ) : null}
        {actionData && "passkeyError" in actionData ? (
          <p role="alert">{actionData.passkeyError}</p>
        ) : null}
        <AddPasskey />
      </Card>
      <Card className="editor">
        <h2>Password</h2>
        {owner ? (
          <p className="muted">
            The owner signs in with the administrator password or Google. It is
            set in the deployment, not here.
          </p>
        ) : (
          <Form className="stack" method="post">
            <p className="muted">
              {hasPassword
                ? "Change the password you use with your email on the sign-in page."
                : "You sign in with Google. Set a password to also sign in with your email on the sign-in page."}{" "}
              Saving signs out every other browser; this one stays signed in.
            </p>
            {hasPassword ? (
              <Field
                autoComplete="current-password"
                label="Current password"
                name="current_password"
                required
                type="password"
              />
            ) : null}
            <Field
              autoComplete="new-password"
              label={hasPassword ? "New password" : "Password"}
              name="password"
              required
              type="password"
            />
            <Field
              autoComplete="new-password"
              label="Confirm password"
              name="confirm_password"
              required
              type="password"
            />
            <p className="muted">At least 8 characters.</p>
            {actionData && "error" in actionData ? (
              <p role="alert">{actionData.error}</p>
            ) : null}
            {actionData && "saved" in actionData ? (
              <p role="status">
                Password saved. Other browsers are signed out.
              </p>
            ) : null}
            <div className="row">
              <button type="submit">
                {hasPassword ? "Change password" : "Set password"}
              </button>
            </div>
          </Form>
        )}
      </Card>
      <Card className="editor">
        <h2>Getting started</h2>
        {onboarding.dismissedAt !== null ? (
          <Form action="/onboarding" className="stack" method="post">
            <p className="muted">
              The getting-started checklist is hidden on To-dos and Skills.
            </p>
            <input name="dismissed" type="hidden" value="0" />
            <input name="back" type="hidden" value="/todos" />
            <div className="row">
              <button className="ghost" type="submit">
                Show it again
              </button>
            </div>
          </Form>
        ) : (
          <p className="muted">
            {onboarding.complete
              ? "Every getting-started step is done."
              : "The getting-started checklist shows on To-dos and Skills until you hide it or finish it."}
          </p>
        )}
      </Card>
    </ApplicationShell>
  );
}
