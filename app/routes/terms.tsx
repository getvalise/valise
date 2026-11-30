import { LegalPage, Owner } from "~/features/legal/legal-page";
import type { Route } from "./+types/terms";

/**
 * Terms of service for the hosted Valise. Owner-approved text; facts the
 * owner alone can supply are <Owner> markers. docs/operations/legal-pages.md.
 */

export const meta: Route.MetaFunction = () => [
  { title: "Terms of service · Valise" },
  {
    name: "description",
    content: "The terms for using the hosted Valise at app.valise.run.",
  },
];

export default function Terms() {
  return (
    <LegalPage
      lede={
        <>
          The terms for using the hosted Valise at app.valise.run and the
          clients that connect to it.
        </>
      }
      title="Terms of service"
    >
      <section>
        <h2>The agreement</h2>
        <p>
          These terms are between you and <Owner>legal entity</Owner>, which
          runs the hosted Valise at app.valise.run. By using it you accept them
          and the <a href="/privacy">privacy policy</a>. They cover the hosted
          service only. The Valise source code is licensed separately: the
          server under the GNU Affero General Public License v3.0, the clients
          under the Apache License 2.0. A Valise you host yourself is governed
          by those licences, not by these terms.
        </p>
      </section>

      <section>
        <h2>Accounts</h2>
        <ul>
          <li>Accounts are by invitation. You must be at least 13.</li>
          <li>
            Keep your password, passkeys and tokens to yourself. You are
            responsible for what is done with your account, including by the AI
            clients and machines you connect to it.
          </li>
          <li>
            A client you connect acts for you within the scopes you granted it.
            Revoke it under Connections when you no longer want it to.
          </li>
        </ul>
      </section>

      <section>
        <h2>Your content</h2>
        <p>
          What you save in Valise stays yours. You give the operator permission
          to store, copy, index, process and transmit it only as needed to run
          Valise for you, including through the services named in the privacy
          policy. You must have the right to save what you save, including pages
          you archive and files you upload. A page you publish as public can be
          read by anyone with its link, and you are responsible for what it
          contains.
        </p>
      </section>

      <section>
        <h2>Acceptable use</h2>
        <p>Do not use Valise to:</p>
        <ul>
          <li>break the law or infringe anyone's rights;</li>
          <li>store or publish malware, or content that exploits children;</li>
          <li>
            reach another account's data, or get around scopes, rate limits or
            other protections;
          </li>
          <li>
            place a load on the service that disrupts it for others, or resell
            access to it.
          </li>
        </ul>
        <p>
          The operator may remove content, or suspend or close an account, that
          breaks these rules.
        </p>
      </section>

      <section>
        <h2>Other services</h2>
        <p>
          Valise works with AI clients and models it does not run, such as
          Claude, ChatGPT and Codex. Their use is governed by their providers'
          own terms, and the operator is not responsible for what they do with
          what Valise returns to them.
        </p>
      </section>

      <section>
        <h2>Price and availability</h2>
        <p>
          Valise does not currently charge for accounts. AI processing on an
          account is capped by a spending limit. Valise is maintained by one
          person, so there is no service level or response time. Features may
          change and the service may be discontinued; the operator will give
          notice on this site before shutting it down so you can export your
          data. Valise is backed up daily, but keep your own copy of anything
          you cannot afford to lose.
        </p>
      </section>

      <section>
        <h2>Ending</h2>
        <p>
          You may stop using Valise at any time and ask for your account to be
          deleted, as the privacy policy describes. The operator may suspend or
          close an account that breaks these terms.
        </p>
      </section>

      <section>
        <h2>Warranty and liability</h2>
        <p>
          Valise is provided as is and as available, without warranties of any
          kind, to the extent the law allows. To the extent the law allows, the
          operator is not liable for indirect or consequential loss, or for loss
          of data or profits, arising from your use of Valise. Nothing in these
          terms limits liability that cannot be limited by law.
        </p>
      </section>

      <section>
        <h2>Law</h2>
        <p>
          These terms are governed by <Owner>governing law</Owner>, and disputes
          go to <Owner>courts with jurisdiction</Owner>.
        </p>
      </section>

      <section>
        <h2>Changes and contact</h2>
        <p>
          A change to these terms is published on this page with a new date at
          the top; using Valise after that means you accept it. Questions go to{" "}
          <Owner>contact email</Owner>.
        </p>
      </section>
    </LegalPage>
  );
}
