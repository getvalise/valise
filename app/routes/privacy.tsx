import { LegalPage, Owner } from "~/features/legal/legal-page";
import type { Route } from "./+types/privacy";

/**
 * The privacy policy the Chrome Web Store, Anthropic's directory and OpenAI's
 * directory link to. Every claim is traced to its file in
 * docs/operations/legal-pages.md; change the code and that table together.
 */

export const meta: Route.MetaFunction = () => [
  { title: "Privacy policy · Valise" },
  {
    name: "description",
    content:
      "What the hosted Valise at app.valise.run and its clients collect, why, who processes it and how long it is kept.",
  },
];

export default function Privacy() {
  return (
    <LegalPage
      lede={
        <>
          What the hosted Valise at app.valise.run, its Chrome extension, its
          plugins and its command-line client collect, why, who processes it and
          how long it is kept.
        </>
      }
      title="Privacy policy"
    >
      <section>
        <h2>Who runs Valise</h2>
        <p>
          The hosted Valise at app.valise.run is run by{" "}
          <Owner>legal entity</Owner>, <Owner>postal address</Owner>. Write to{" "}
          <Owner>contact email</Owner> about anything in this policy.
        </p>
        <p>
          Valise is open source. A Valise someone hosts at another address is
          run by them, and this policy does not cover it.
        </p>
      </section>

      <section>
        <h2>What Valise is for</h2>
        <p>
          Valise stores the skills, memories, to-dos, bookmarks, files and
          transcripts you choose to save, and serves them back to you and to the
          AI clients you connect: the console, MCP clients such as Claude and
          ChatGPT, the Chrome extension, the iPhone shortcut and the Valise
          command-line client. Everything below is used only to provide that
          service to you.
        </p>
      </section>

      <section>
        <h2>What Valise stores and for how long</h2>
        <div className="legal-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Why</th>
                <th scope="col">Kept</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td data-label="Data">
                  Account: your email address, the display name you give, a
                  password hash or the verified email Google returns, passkeys,
                  and the invite you joined with.
                </td>
                <td data-label="Why">
                  To sign you in and keep your data yours.
                </td>
                <td data-label="Kept">Until your account is deleted.</td>
              </tr>
              <tr>
                <td data-label="Data">
                  What you save: skills and every version of them, memories and
                  every revision, to-dos and their updates, bookmarks with their
                  article text, notes, tags and projects, uploaded files,
                  full-page archives, published pages and transcripts.
                </td>
                <td data-label="Why">It is the service.</td>
                <td data-label="Kept">
                  Until you delete it or your account is deleted. Deleting a
                  file removes its bytes. Deleting a skill, memory or bookmark
                  hides it; it and its earlier versions stay with your account
                  until the account is deleted.
                </td>
              </tr>
              <tr>
                <td data-label="Data">
                  Derived data: a search index, text embeddings, and summaries,
                  key concepts and suggested tags for bookmarks and processed
                  files.
                </td>
                <td data-label="Why">To find and describe what you saved.</td>
                <td data-label="Kept">As long as the item it was made from.</td>
              </tr>
              <tr>
                <td data-label="Data">
                  Connections: the AI clients you approve, the scopes you
                  granted them, and their tokens.
                </td>
                <td data-label="Why">
                  To let a client act for you, and only within its scopes.
                </td>
                <td data-label="Kept">
                  Access tokens one hour, refresh tokens 30 days, a client
                  registration 90 days, or until you revoke the connection.
                </td>
              </tr>
              <tr>
                <td data-label="Data">
                  Call log: each request a client makes, with the tool, its
                  arguments up to 8 KB, the reason the client gave, the client's
                  name and user agent, the session name and hostname a plugin
                  sends, and the outcome.
                </td>
                <td data-label="Why">
                  So you can see what your agents did, and to debug.
                </td>
                <td data-label="Kept">30 days.</td>
              </tr>
              <tr>
                <td data-label="Data">
                  Sign-in trail: sign-ins, failed sign-ins, sign-outs and
                  connection approvals, with IP address and user agent.
                </td>
                <td data-label="Why">Security.</td>
                <td data-label="Kept">90 days.</td>
              </tr>
              <tr>
                <td data-label="Data">
                  Usage counters: AI processing cost and embedding volume per
                  account.
                </td>
                <td data-label="Why">To enforce spending limits.</td>
                <td data-label="Kept">
                  Embedding volume 90 days, cost 400 days.
                </td>
              </tr>
              <tr>
                <td data-label="Data">
                  Telemetry: a trace record of each request (no arguments or
                  results), and OpenTelemetry data your own agent sends if you
                  grant it the telemetry scope. Claude Code attaches your email
                  address and account ids to what it sends.
                </td>
                <td data-label="Why">Performance analysis.</td>
                <td data-label="Kept">
                  90 days, and removed the night after your account is deleted.
                </td>
              </tr>
              <tr>
                <td data-label="Data">
                  Hook run reports from machines that run your hooks.
                </td>
                <td data-label="Why">So you can see what ran.</td>
                <td data-label="Kept">90 days.</td>
              </tr>
              <tr>
                <td data-label="Data">
                  A session cookie when you sign in to the console.
                </td>
                <td data-label="Why">To keep you signed in.</td>
                <td data-label="Kept">30 days, or until you sign out.</td>
              </tr>
              <tr>
                <td data-label="Data">
                  Backups: a daily copy of the database and your original files.
                </td>
                <td data-label="Why">Recovery after a fault.</td>
                <td data-label="Kept">
                  Daily copies for 7 days, then one a week for 4 more weeks.
                  Each copy is locked against deletion for 30 days, so something
                  you delete can remain in a backup for up to about five weeks.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          The console sets no advertising or analytics cookies and loads no
          third-party trackers.
        </p>
      </section>

      <section>
        <h2>The Chrome extension</h2>
        <p>
          Valise capture saves the page you are viewing to your own Valise.
          Before it sends anything it shows what it sends and asks you to agree;
          closing it without agreeing sends nothing.
        </p>
        <ul>
          <li>
            It reads only the tab you open it on, after you click it. When it
            opens, it sends that page's address and title to show whether you
            saved it already.
          </li>
          <li>
            When you choose a save, it sends the article's text, a full copy of
            the page with its stylesheet, images and fonts, or the text you
            selected, with the project, tags and note you chose.
          </li>
          <li>
            It sends only to the Valise you connected it to: app.valise.run, or
            an address you enter yourself in Settings, for which it asks
            Chrome's permission for that one host.
          </li>
          <li>
            It keeps the Valise address, its sign-in tokens, your settings and
            your agreement in this browser profile's local extension storage.
            They are never synced and never sent anywhere else.
          </li>
          <li>
            It reads no browsing history, cookies or other tabs, and runs
            nothing on pages you have not opened it on.
          </li>
        </ul>
        <p>
          Disconnect in its Settings, or revoke "Valise capture" in Valise under
          Connections. Uninstalling removes the local copy only; what you saved
          stays in your Valise until you delete it.
        </p>
        <p>
          The use of information received from Google APIs will adhere to the
          Chrome Web Store User Data Policy, including the Limited Use
          requirements.
        </p>
      </section>

      <section>
        <h2>Plugins and the command-line client</h2>
        <p>
          The Valise plugin for Claude Code sends the session id, session name,
          hostname and plugin version with each request, so the call log can
          tell your machines and sessions apart. Its hook sends the error text
          of a failed shell command to Valise search, to look for a saved fix.
        </p>
        <p>
          The Valise command-line client uploads transcripts only for the
          projects you name in its configuration; none are named by default. A
          transcript holds your messages, the assistant's replies, the names of
          the tools it called with a one-line summary of their arguments, and
          tool and API errors. It holds no successful tool results, no model
          reasoning and no system prompts.
        </p>
      </section>

      <section>
        <h2>Who processes your data</h2>
        <p>
          Valise does not sell your data, use it for advertising, or use it to
          decide credit or lending. Nobody reads your content unless you ask for
          help with it, to investigate a security problem, or to comply with the
          law. These services process it to run Valise:
        </p>
        <div className="legal-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Recipient</th>
                <th scope="col">What it receives</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td data-label="Recipient">Cloudflare</td>
                <td data-label="What it receives">
                  Everything above. Valise runs on Cloudflare Workers and keeps
                  its data in Cloudflare D1, R2, Workers KV, Durable Objects and
                  Vectorize. Cloudflare Workers AI makes the embeddings,
                  summaries and key concepts. Cloudflare keeps request logs for
                  the Worker.
                </td>
              </tr>
              <tr>
                <td data-label="Recipient">TypeSafe</td>
                <td data-label="What it receives">
                  Each search query, with the title, matching snippet and up to
                  2 KB of text of each candidate result, to rank the results.
                  Nothing else.
                </td>
              </tr>
              <tr>
                <td data-label="Recipient">Resend</td>
                <td data-label="What it receives">
                  Your email address and the verification link, when you sign up
                  with a password.
                </td>
              </tr>
              <tr>
                <td data-label="Recipient">Google</td>
                <td data-label="What it receives">
                  Your sign-in, if you choose Continue with Google. Valise asks
                  Google only for your verified email address.
                </td>
              </tr>
              <tr>
                <td data-label="Recipient">MotherDuck</td>
                <td data-label="What it receives">
                  Telemetry, which the operator copies there for performance
                  analysis. The copy is kept no longer than the telemetry
                  itself: 90 days, and removed when your account is deleted.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          The AI clients you connect, such as Claude, ChatGPT or Codex, receive
          what Valise returns to them, under their own privacy policies. A page
          you publish as public can be opened by anyone who has its link. When
          you save a bookmark without its article text, Valise fetches that page
          once from its own server, where the site's robots.txt allows it. When
          you add a skill from skills.sh or GitHub, Valise downloads it from
          there.
        </p>
      </section>

      <section>
        <h2>Your choices</h2>
        <ul>
          <li>
            Delete skills, memories, bookmarks and files in the console at any
            time. To-dos and transcripts cannot yet be deleted one at a time;
            ask for their removal at the address below.
          </li>
          <li>
            Revoke any client under Connections; its tokens stop working at
            once.
          </li>
          <li>
            Export your library with the export script described in the Valise
            repository.
          </li>
          <li>
            Ask <Owner>contact email</Owner> for a copy of your data, a
            correction, or the deletion of your account. Valise has no
            self-service account deletion yet; the operator deletes the account
            and everything it holds on request, and backups age out within about
            five weeks after that.
          </li>
        </ul>
      </section>

      <section>
        <h2>Security</h2>
        <p>
          Every connection to Valise uses HTTPS. Passwords are stored as hashes.
          Each account's data is kept apart from every other account's, and each
          client sees only the scopes you granted it. Report a vulnerability
          through the Security tab of the Valise repository on GitHub.
        </p>
      </section>

      <section>
        <h2>Children</h2>
        <p>
          Valise is not directed at children under 13, and nobody under 13 may
          use it.
        </p>
      </section>

      <section>
        <h2>Changes</h2>
        <p>
          A change to this policy is published on this page with a new date at
          the top.
        </p>
      </section>
    </LegalPage>
  );
}
