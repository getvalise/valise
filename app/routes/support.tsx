import { LegalPage, Owner } from "~/features/legal/legal-page";
import type { Route } from "./+types/support";

/**
 * Where a member, a store reviewer or a directory user goes for help.
 * docs/operations/legal-pages.md.
 */

const REPO = "https://github.com/getvalise/valise";

export const meta: Route.MetaFunction = () => [
  { title: "Support · Valise" },
  {
    name: "description",
    content:
      "How to get help with Valise, report a bug or a vulnerability, and manage your connections and data.",
  },
];

export default function Support() {
  return (
    <LegalPage
      lede={
        <>
          How to get help with the hosted Valise, its Chrome extension and its
          plugins.
        </>
      }
      title="Support"
    >
      <section>
        <h2>Contact</h2>
        <ul>
          <li>
            Questions about your account or data: <Owner>contact email</Owner>.
          </li>
          <li>
            Bugs and feature requests:{" "}
            <a href={`${REPO}/issues`}>GitHub issues</a>. Issues are public, so
            leave out anything private.
          </li>
          <li>
            Vulnerabilities: report privately through the Security tab of the{" "}
            <a href={`${REPO}/security`}>Valise repository</a>, never in a
            public issue.
          </li>
        </ul>
        <p>
          Valise is maintained by one person, so there is no guaranteed response
          time.
        </p>
      </section>

      <section>
        <h2>Common tasks</h2>
        <dl className="legal-tasks">
          <div>
            <dt>Connect a client</dt>
            <dd>
              Add https://app.valise.run/mcp as a connector in Claude, ChatGPT
              or any MCP client, sign in, and approve it. Connections in the
              console lists every client you approved.
            </dd>
          </div>
          <div>
            <dt>Disconnect a client</dt>
            <dd>
              Revoke it under Connections. Its tokens stop working at once.
            </dd>
          </div>
          <div>
            <dt>Disconnect the Chrome extension</dt>
            <dd>
              Choose Disconnect in its Settings, or revoke "Valise capture"
              under Connections. Uninstalling it removes only the copy in your
              browser.
            </dd>
          </div>
          <div>
            <dt>Sign-in trouble</dt>
            <dd>
              Accounts are by invitation. If you cannot sign in, ask the person
              who invited you or write to <Owner>contact email</Owner> for a
              password reset link.
            </dd>
          </div>
          <div>
            <dt>Export or delete your data</dt>
            <dd>
              Delete items in the console, export your library with the export
              script in the repository, and ask <Owner>contact email</Owner> to
              delete your account. The <a href="/privacy">privacy policy</a>{" "}
              says what is kept and for how long.
            </dd>
          </div>
        </dl>
      </section>

      <section>
        <h2>Documentation</h2>
        <p>
          Setup, the MCP tools and self-hosting are documented in the{" "}
          <a href={REPO}>Valise repository</a>.
        </p>
      </section>
    </LegalPage>
  );
}
