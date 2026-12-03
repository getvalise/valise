-- valise:by-hand repairs the 10 X bookmarks whose embed article stood in for notes (ADR-0015, amendment of 2026-12-03): the 2 whose notes hold an X Article get a revision 2 with the post in notes and the Article as their article; the 8 whose notes hold the post lose the 30-word embed article; all 10 are made due so the drain re-summarises and re-projects them. Owner go-ahead 2026-12-03.
-- Every statement names production's ids and checks the state they had on 2026-12-03, so a local or test database is unchanged by it.
-- src_9df89ca2-a356-4e73-ab8a-76a8365e7223: "How to build a knowledge factory", 1419 words of Article moved out of notes.
INSERT INTO source_revisions (revision_id, source_id, revision, kind, title, url, notes, project, tags_json, authors_json, source_agent, source_client, source_session, published_at, created_at)
SELECT 'srv_7095c3c1-3546-405c-87f9-7103d1f0b855', s.source_id, s.revision + 1, s.kind, s.title, s.url, 'Saved from X bookmarks. Posted 2026-11-21 by Harrison Chase (@hwchase17).

> all our agents at langchain (internal GTM & content agents, LangSmith Engine) have a learning loop with similar pieces
>
> wrote about what we think makes up a "knowledge factory"', s.project, s.tags_json, s.authors_json, 'valise-migration-0090', 'migration', NULL, s.published_at, unixepoch()
  FROM sources s
 WHERE s.source_id = 'src_9df89ca2-a356-4e73-ab8a-76a8365e7223' AND s.revision = 1 AND instr(s.notes, 'X Article:') > 0;--> statement-breakpoint
INSERT INTO source_revision_assets (source_id, revision, asset_id, position)
SELECT r.source_id, r.revision + 1, r.asset_id, r.position
  FROM source_revision_assets r JOIN sources s ON s.source_id = r.source_id AND s.revision = r.revision
 WHERE r.source_id = 'src_9df89ca2-a356-4e73-ab8a-76a8365e7223'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_7095c3c1-3546-405c-87f9-7103d1f0b855' AND revision = s.revision + 1);--> statement-breakpoint
INSERT INTO source_articles (source_id, revision, user_id, detected, markdown, text, truncated, word_count, page_word_count, extractor, published, site_name, canonical_url, lead_image, description, language, created_at)
SELECT s.source_id, s.revision + 1, s.user_id, 1, '# How to build a knowledge factory

In order to make AI work for your company, the missing bit is not better models, it’s not just more context - it’s better knowledge. It’s knowledge of how your company works, what standards for operating you have in place, where data is stored and how it’s accessed.

Your most efficient employees have this knowledge in their head. They know who to talk to, where to go to answer questions, why you do things in a particular way. That knowledge is often tacit, implicit, scattered - sometimes present only in their head, sometimes scattered across a variety of documents.

In order to make AI work for your company, you need to collect, curate, and maintain a representation of that knowledge to pass to agents. The system that helps you do that is what we’re calling a knowledge factory.

We’ve built this at LangChain in a few ways. Our internal GTM and content studio agents are powered by a knowledge factory. LangSmith Engine (our agent that runs over traces and suggests fixes) maintains a knowledge factory per agent as well. This blog shares our learnings.

**Context vs knowledge**

Context is what an agent has available when doing a task.

Knowledge is the reusable understanding we maintain so it can do that task correctly: what a metric means, which source to trust, or how we handle a particular situation. Sometimes written down, often not.

A knowledge factory turns scattered documents and experience into knowledge that can become context for future work.

So knowledge is a form of context that the agent will get, but it’s often not (and shouldn’t be) the only context the agent gets. Other types of context you already ingest/store reliably, and that can just be provided directly to the agent (see the section on quickly changing data below).

**From Software Factory to Knowledge Factory**

The idea of software factories has risen sharply over the past year and a half. The idea is that rather than having your best engineers actually build software, they should build the factory (the systems) to help everyone at the company build software more efficiently. The actual building of the software can be done by agents.

General knowledge work is now following a similar path. Agents are good enough to make presentations, launch videos, do outbound. You should be leveraging them as much as possible for those tasks. But in order for them to accomplish those tasks they need all that tacit, implicit, scattered knowledge.

That is where you should devote resources. You need to build that knowledge, and more importantly a factory to collect, curate and maintain that knowledge. That is what will let you outsource more general knowledge tasks to agents.

**The pieces of knowledge**

There are generally a few pieces of knowledge you want to maintain.

- How to do the work — Skills. Procedures, instructions, and scripts for accomplishing tasks the way your company expects.
- How the business works — Domain knowledge. Definitions, policies, and facts about your products, customers, competitors, and organization.
- Where to get current information — Data access guidance. Which sources to use, what data lives where, and how to query it.

Skills: these are procedures for how to do things “properly” inside your company. Instructions, scripts, for how to accomplish tasks in the particular way that your company requires. Often times, these were never written down before (instead passed coworker to coworker). You should strive to write them down.

Domain knowledge: this is knowledge that does not go stale frequently. It is often core information about people, products, competitors. This is often information that was written down - but was usually incomplete (or incorrect) just due to the sheer amount of knowledge here.

Data access guidance: You should have a good data strategy (Snowflake, Databricks, etc). That’s the foundation of useful agents. If the source of truth of data is there already, and it’s complete and up to date - there’s no need to maintain a separate copy. Rather, the new thing you’ll want to maintain is clear instructions on what data lives where and how to query it.

**The pieces of the factory**

All of this information is needed for useful agents. Don’t try to maintain it manually - that’s a herculean effort. Rather, you will want to create a system for maintaining it. Generally, the pieces look like:

A way for agents to flag missing knowledge: One of the best ways to learn what pieces of knowledge are missing is to have agents flag it as they are working. If they are asked to do something, and can’t find information, or find information that they discover is wrong - they should flag it! Give the agent a tool to at a minimum report what is wrong, and optionally suggest the correct update.

The curator agent: an agent to update, curate, and maintain this knowledge: This knowledge should not be kept up to date manually - too much work. And it should not be kept up to date solely by the agents that use it - they are great at flagging what’s wrong or missing, but fixing it requires deep understanding of the underlying knowledge and other sources of data. Asking agents - who are mainly trying to accomplish their own goals - to properly update and maintain this knowledge will cause it to become unruly and full of contradictions. Rather - you will want a curator agent that runs in the background, on some cadence, to update this knowledge. It should have access to all the raw sources of data (Notion, Slack, etc) where this knowledge may be scattered. It should have access to agent traces, so it can see how people are trying to use agents and codify that into skills. It should have access to the things that agents have flagged as wrong (the above section).

Storage for the knowledge: In some ways, this is actually the least important thing. You can store this knowledge in skill format in GitHub. In a single file in Notion. In OKF format in LangSmith Context Hub. In a knowledge graph in Neo4j. The curator agent should know how to interact with all of these formats (not that hard). In other ways, this is the least explored area. How do you represent memory? As an industry, we’ve converged on skills for “procedural memory”. For more semantic memory, a different standard will likely emerge (OKF?). It is early and no standard has yet emerged - so it’s probably best to not be too prescriptive or overly complicate what this format should look like.

**Putting it all together**

Let’s finish with an end to end example of an agent preparing a revenue report.

There’s base context the agent will need: the raw revenue numbers, stored in BigQuery and Salesforce.

Then there’s knowledge. It may consist of a few different types:

- Skills: how to create reports in LangChain style. These are stored in GitHub in the standard skills format.
- Long duration knowledge: the way we calculate ARR. This is stored in a company wiki.
- How to access quickly changing knowledge: how to access that raw data in BigQuery/Salesforce. These are also just stored as skills, but this time in Context Hub.

The agent runs. Maybe it notices that we renamed a column in BigQuery. It figures out the correct column on the fly. It uses its tool it has to report issues to flag this, and suggest the proper column name.

After it creates the report, our finance lead works synchronously with the agent to fix a few formatting issues, including telling it to use a new header we now need to use for all LangChain documents.

That night, the curator agent sees the flagged issue. It also inspects the traces of the agent and notices this back and forth with our finance lead. It updates the relevant skills accordingly (to use the new column when fetching data, and to use the new header when drafting report).

**Conclusion**

The goal isn’t to document everything before agents can start working. It’s to build a system where doing the work reveals what knowledge is missing, and resolving those gaps makes future work better. Start with one recurring workflow, inspect where agents struggle, and close that loop.

We’ve built this at LangChain, and are working with a few customers to bring this to their agents (internal and external). If you’re interested in this - please reach out, we can help!', 'How to build a knowledge factory

In order to make AI work for your company, the missing bit is not better models, it’s not just more context - it’s better knowledge. It’s knowledge of how your company works, what standards for operating you have in place, where data is stored and how it’s accessed.

Your most efficient employees have this knowledge in their head. They know who to talk to, where to go to answer questions, why you do things in a particular way. That knowledge is often tacit, implicit, scattered - sometimes present only in their head, sometimes scattered across a variety of documents.

In order to make AI work for your company, you need to collect, curate, and maintain a representation of that knowledge to pass to agents. The system that helps you do that is what we’re calling a knowledge factory.

We’ve built this at LangChain in a few ways. Our internal GTM and content studio agents are powered by a knowledge factory. LangSmith Engine (our agent that runs over traces and suggests fixes) maintains a knowledge factory per agent as well. This blog shares our learnings.

Context vs knowledge

Context is what an agent has available when doing a task.

Knowledge is the reusable understanding we maintain so it can do that task correctly: what a metric means, which source to trust, or how we handle a particular situation. Sometimes written down, often not.

A knowledge factory turns scattered documents and experience into knowledge that can become context for future work.

So knowledge is a form of context that the agent will get, but it’s often not (and shouldn’t be) the only context the agent gets. Other types of context you already ingest/store reliably, and that can just be provided directly to the agent (see the section on quickly changing data below).

From Software Factory to Knowledge Factory

The idea of software factories has risen sharply over the past year and a half. The idea is that rather than having your best engineers actually build software, they should build the factory (the systems) to help everyone at the company build software more efficiently. The actual building of the software can be done by agents.

General knowledge work is now following a similar path. Agents are good enough to make presentations, launch videos, do outbound. You should be leveraging them as much as possible for those tasks. But in order for them to accomplish those tasks they need all that tacit, implicit, scattered knowledge.

That is where you should devote resources. You need to build that knowledge, and more importantly a factory to collect, curate and maintain that knowledge. That is what will let you outsource more general knowledge tasks to agents.

The pieces of knowledge

There are generally a few pieces of knowledge you want to maintain.

- How to do the work — Skills. Procedures, instructions, and scripts for accomplishing tasks the way your company expects.
- How the business works — Domain knowledge. Definitions, policies, and facts about your products, customers, competitors, and organization.
- Where to get current information — Data access guidance. Which sources to use, what data lives where, and how to query it.

Skills: these are procedures for how to do things “properly” inside your company. Instructions, scripts, for how to accomplish tasks in the particular way that your company requires. Often times, these were never written down before (instead passed coworker to coworker). You should strive to write them down.

Domain knowledge: this is knowledge that does not go stale frequently. It is often core information about people, products, competitors. This is often information that was written down - but was usually incomplete (or incorrect) just due to the sheer amount of knowledge here.

Data access guidance: You should have a good data strategy (Snowflake, Databricks, etc). That’s the foundation of useful agents. If the source of truth of data is there already, and it’s complete and up to date - there’s no need to maintain a separate copy. Rather, the new thing you’ll want to maintain is clear instructions on what data lives where and how to query it.

The pieces of the factory

All of this information is needed for useful agents. Don’t try to maintain it manually - that’s a herculean effort. Rather, you will want to create a system for maintaining it. Generally, the pieces look like:

A way for agents to flag missing knowledge: One of the best ways to learn what pieces of knowledge are missing is to have agents flag it as they are working. If they are asked to do something, and can’t find information, or find information that they discover is wrong - they should flag it! Give the agent a tool to at a minimum report what is wrong, and optionally suggest the correct update.

The curator agent: an agent to update, curate, and maintain this knowledge: This knowledge should not be kept up to date manually - too much work. And it should not be kept up to date solely by the agents that use it - they are great at flagging what’s wrong or missing, but fixing it requires deep understanding of the underlying knowledge and other sources of data. Asking agents - who are mainly trying to accomplish their own goals - to properly update and maintain this knowledge will cause it to become unruly and full of contradictions. Rather - you will want a curator agent that runs in the background, on some cadence, to update this knowledge. It should have access to all the raw sources of data (Notion, Slack, etc) where this knowledge may be scattered. It should have access to agent traces, so it can see how people are trying to use agents and codify that into skills. It should have access to the things that agents have flagged as wrong (the above section).

Storage for the knowledge: In some ways, this is actually the least important thing. You can store this knowledge in skill format in GitHub. In a single file in Notion. In OKF format in LangSmith Context Hub. In a knowledge graph in Neo4j. The curator agent should know how to interact with all of these formats (not that hard). In other ways, this is the least explored area. How do you represent memory? As an industry, we’ve converged on skills for “procedural memory”. For more semantic memory, a different standard will likely emerge (OKF?). It is early and no standard has yet emerged - so it’s probably best to not be too prescriptive or overly complicate what this format should look like.

Putting it all together

Let’s finish with an end to end example of an agent preparing a revenue report.

There’s base context the agent will need: the raw revenue numbers, stored in BigQuery and Salesforce.

Then there’s knowledge. It may consist of a few different types:

- Skills: how to create reports in LangChain style. These are stored in GitHub in the standard skills format.
- Long duration knowledge: the way we calculate ARR. This is stored in a company wiki.
- How to access quickly changing knowledge: how to access that raw data in BigQuery/Salesforce. These are also just stored as skills, but this time in Context Hub.

The agent runs. Maybe it notices that we renamed a column in BigQuery. It figures out the correct column on the fly. It uses its tool it has to report issues to flag this, and suggest the proper column name.

After it creates the report, our finance lead works synchronously with the agent to fix a few formatting issues, including telling it to use a new header we now need to use for all LangChain documents.

That night, the curator agent sees the flagged issue. It also inspects the traces of the agent and notices this back and forth with our finance lead. It updates the relevant skills accordingly (to use the new column when fetching data, and to use the new header when drafting report).

Conclusion

The goal isn’t to document everything before agents can start working. It’s to build a system where doing the work reveals what knowledge is missing, and resolving those gaps makes future work better. Start with one recurring workflow, inspect where agents struggle, and close that loop.

We’ve built this at LangChain, and are working with a few customers to bring this to their agents (internal and external). If you’re interested in this - please reach out, we can help!', 0, 1419, 1419, 'x-bookmarks-recipe', '2026-11-21T16:40:42.000Z', 'X', NULL, NULL, NULL, 'en', unixepoch()
  FROM sources s
 WHERE s.source_id = 'src_9df89ca2-a356-4e73-ab8a-76a8365e7223'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_7095c3c1-3546-405c-87f9-7103d1f0b855' AND revision = s.revision + 1);--> statement-breakpoint
UPDATE sources SET revision = revision + 1, notes = 'Saved from X bookmarks. Posted 2026-11-21 by Harrison Chase (@hwchase17).

> all our agents at langchain (internal GTM & content agents, LangSmith Engine) have a learning loop with similar pieces
>
> wrote about what we think makes up a "knowledge factory"', updated_at = unixepoch(), enrichment_due_at = 0
 WHERE source_id = 'src_9df89ca2-a356-4e73-ab8a-76a8365e7223'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_7095c3c1-3546-405c-87f9-7103d1f0b855' AND revision = sources.revision + 1);--> statement-breakpoint
-- src_d12a5240-6e65-48bc-89bb-e1f25c74f1e5: "Crashing the cost of data intelligence", 801 words of Article moved out of notes.
INSERT INTO source_revisions (revision_id, source_id, revision, kind, title, url, notes, project, tags_json, authors_json, source_agent, source_client, source_session, published_at, created_at)
SELECT 'srv_cd88b332-b24b-4597-9eae-99058d39c4f6', s.source_id, s.revision + 1, s.kind, s.title, s.url, 'Saved from X bookmarks. Posted 2026-11-09 by Hex (@hexanalytics).

> We’ve cut the cost of an agent conversation 75% this year, even as the agent got far more powerful, with more context and more background curation.
>
> Our CTO Caitlin Colgrove on how we did it, and why we optimize for intelligence per dollar, not tokens.', s.project, s.tags_json, s.authors_json, 'valise-migration-0090', 'migration', NULL, s.published_at, unixepoch()
  FROM sources s
 WHERE s.source_id = 'src_d12a5240-6e65-48bc-89bb-e1f25c74f1e5' AND s.revision = 1 AND instr(s.notes, 'X Article:') > 0;--> statement-breakpoint
INSERT INTO source_revision_assets (source_id, revision, asset_id, position)
SELECT r.source_id, r.revision + 1, r.asset_id, r.position
  FROM source_revision_assets r JOIN sources s ON s.source_id = r.source_id AND s.revision = r.revision
 WHERE r.source_id = 'src_d12a5240-6e65-48bc-89bb-e1f25c74f1e5'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_cd88b332-b24b-4597-9eae-99058d39c4f6' AND revision = s.revision + 1);--> statement-breakpoint
INSERT INTO source_articles (source_id, revision, user_id, detected, markdown, text, truncated, word_count, page_word_count, extractor, published, site_name, canonical_url, lead_image, description, language, created_at)
SELECT s.source_id, s.revision + 1, s.user_id, 1, '# Crashing the cost of data intelligence

Last October, we introduced the world’s first fully featured analytics agent. In the year since, token consumption has grown nearly 100x and keeps climbing.

We’re thrilled with the value customers are getting. But tokens cost money, and a lot of tokens can cost a lot of money. For some customers, that was getting in the way.

So we ruthlessly optimized, cutting cost per thread (a multi-message conversation with the Hex agent) nearly 75%: from a high of $6.44 in January to $1.64 today.

Better models helped us bring down the cost of tokens, while improvements to our harness made the agent more efficient at using them. Here''s how we did it—and what''s next.

**Incentives matter**

At Hex, we want to build our business by maximizing customers’ intelligence per dollar.

We make neutral or negative margins on AI consumption. Unlike consumption-only models that reward more token spend or promote model lock-in, ours gives us every reason to help customers spend less. We think that’s right for customers, and for us.

Making it work means making intelligence cheap. For the past six months, we’ve focused on two levers: helping customers take advantage of newer models across vendors to balance cost and intelligence, and reducing the tokens our agent needs to answer questions.

**Cheaper models, but which ones?**

We built our original agent on Opus 4, and for over a year no other model family came close. That changed over the summer with strong releases from OpenAI and competitive open-weight models. But how do you know which models actually work well for different analytical tasks?

That’s why we built DataBench, a benchmark that tests whether AI agents can think like analysts, not just write correct code. Can they navigate messy data, question suspicious results, and draw conclusions the data actually supports?

Early DataBench results showed Kimi 2.7 performed well on typical tasks at less than half the cost of Opus, though below frontier performance. We’ve since made the benchmark harder to better measure the frontier.

The real breakout has been OpenAI’s Luna. It trails Opus on DataBench, but at just 5–10% of the cost, it’s often the right tool for the task. A rigorous benchmark lets us recommend it confidently—and our customers are seeing cost-effective results.

**Special snowflakes**

No benchmark perfectly reflects how a model will perform on your company''s data. That’s why Context Studio lets customers build eval suites and run model sweeps to find their own cost–intelligence sweet spot. Clean, well-modeled environments may run Luna most of the time; more complex ones may still need Opus.

Admins can then monitor conversations with the Hex agent, including those automatically flagged for potential issues. If switching to a cheaper default model doesn''t lead to an increase in flagged issues, that’s a good signal you’re saving money without sacrificing quality.

**Harness hill-climbing with Hero**

We’ve also worked hard to squash token bloat in our harness. There’s no silver bullet, and gains in cost can come at the expense of latency. But we keep finding improvements:

- Improving our long tail of cache misses (hit rate was 94% but misses were expensive)
- Progressive disclosure of tools and moving expensive tools to a subagent
- Reducing doom spirals caused by tool errors
- Careful analysis of common app building patterns and distilling into a small set of skills

To move faster, we built Hero: a background agent that analyzes real user interactions, clusters failure modes, and turns them into actionable harness improvements.

**Breaking through with Hex 4.0**

By June 2026, costs were coming down, but harness complexity had exploded. We had dozens of tools, each with their own complex set of arguments. We’d managed their token footprint, but it was still too much for the model to wield effectively, and worse, a lot of tools were clearly out of distribution for models that had been trained to write code. Further gains needed a different approach.

Enter Hex 4.0. Our code-first rewrite cut the tool set to around 40, making it simpler for the agent to work efficiently.

The result: an expected 20–40% off thread costs, depending on the task—even before more extensive tuning like we had done on the 3.0 harness.

**The path ahead**

AI costs deserve scrutiny. As more people chat with data and vibe code dashboards, inefficient agents and overreliance on expensive models can quickly blow a hole in any budget.

Fortunately, the gains aren’t slowing down. We get a front-row seat to how people use AI for analytics, and are constantly searching for new ways to make it cheaper. In the coming months, we''re taking this a step further by carrying the knowledge from one analysis forward to the next. The Hex agent can then spend less time and fewer tokens rediscovering what it''s already figured out.', 'Crashing the cost of data intelligence

Last October, we introduced the world’s first fully featured analytics agent. In the year since, token consumption has grown nearly 100x and keeps climbing.

We’re thrilled with the value customers are getting. But tokens cost money, and a lot of tokens can cost a lot of money. For some customers, that was getting in the way.

So we ruthlessly optimized, cutting cost per thread (a multi-message conversation with the Hex agent) nearly 75%: from a high of $6.44 in January to $1.64 today.

Better models helped us bring down the cost of tokens, while improvements to our harness made the agent more efficient at using them. Here''s how we did it—and what''s next.

Incentives matter

At Hex, we want to build our business by maximizing customers’ intelligence per dollar.

We make neutral or negative margins on AI consumption. Unlike consumption-only models that reward more token spend or promote model lock-in, ours gives us every reason to help customers spend less. We think that’s right for customers, and for us.

Making it work means making intelligence cheap. For the past six months, we’ve focused on two levers: helping customers take advantage of newer models across vendors to balance cost and intelligence, and reducing the tokens our agent needs to answer questions.

Cheaper models, but which ones?

We built our original agent on Opus 4, and for over a year no other model family came close. That changed over the summer with strong releases from OpenAI and competitive open-weight models. But how do you know which models actually work well for different analytical tasks?

That’s why we built DataBench, a benchmark that tests whether AI agents can think like analysts, not just write correct code. Can they navigate messy data, question suspicious results, and draw conclusions the data actually supports?

Early DataBench results showed Kimi 2.7 performed well on typical tasks at less than half the cost of Opus, though below frontier performance. We’ve since made the benchmark harder to better measure the frontier.

The real breakout has been OpenAI’s Luna. It trails Opus on DataBench, but at just 5–10% of the cost, it’s often the right tool for the task. A rigorous benchmark lets us recommend it confidently—and our customers are seeing cost-effective results.

Special snowflakes

No benchmark perfectly reflects how a model will perform on your company''s data. That’s why Context Studio lets customers build eval suites and run model sweeps to find their own cost–intelligence sweet spot. Clean, well-modeled environments may run Luna most of the time; more complex ones may still need Opus.

Admins can then monitor conversations with the Hex agent, including those automatically flagged for potential issues. If switching to a cheaper default model doesn''t lead to an increase in flagged issues, that’s a good signal you’re saving money without sacrificing quality.

Harness hill-climbing with Hero

We’ve also worked hard to squash token bloat in our harness. There’s no silver bullet, and gains in cost can come at the expense of latency. But we keep finding improvements:

- Improving our long tail of cache misses (hit rate was 94% but misses were expensive)
- Progressive disclosure of tools and moving expensive tools to a subagent
- Reducing doom spirals caused by tool errors
- Careful analysis of common app building patterns and distilling into a small set of skills

To move faster, we built Hero: a background agent that analyzes real user interactions, clusters failure modes, and turns them into actionable harness improvements.

Breaking through with Hex 4.0

By June 2026, costs were coming down, but harness complexity had exploded. We had dozens of tools, each with their own complex set of arguments. We’d managed their token footprint, but it was still too much for the model to wield effectively, and worse, a lot of tools were clearly out of distribution for models that had been trained to write code. Further gains needed a different approach.

Enter Hex 4.0. Our code-first rewrite cut the tool set to around 40, making it simpler for the agent to work efficiently.

The result: an expected 20–40% off thread costs, depending on the task—even before more extensive tuning like we had done on the 3.0 harness.

The path ahead

AI costs deserve scrutiny. As more people chat with data and vibe code dashboards, inefficient agents and overreliance on expensive models can quickly blow a hole in any budget.

Fortunately, the gains aren’t slowing down. We get a front-row seat to how people use AI for analytics, and are constantly searching for new ways to make it cheaper. In the coming months, we''re taking this a step further by carrying the knowledge from one analysis forward to the next. The Hex agent can then spend less time and fewer tokens rediscovering what it''s already figured out.', 0, 801, 801, 'x-bookmarks-recipe', '2026-11-09T18:03:29.000Z', 'X', NULL, NULL, NULL, 'en', unixepoch()
  FROM sources s
 WHERE s.source_id = 'src_d12a5240-6e65-48bc-89bb-e1f25c74f1e5'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_cd88b332-b24b-4597-9eae-99058d39c4f6' AND revision = s.revision + 1);--> statement-breakpoint
UPDATE sources SET revision = revision + 1, notes = 'Saved from X bookmarks. Posted 2026-11-09 by Hex (@hexanalytics).

> We’ve cut the cost of an agent conversation 75% this year, even as the agent got far more powerful, with more context and more background curation.
>
> Our CTO Caitlin Colgrove on how we did it, and why we optimize for intelligence per dollar, not tokens.', updated_at = unixepoch(), enrichment_due_at = 0
 WHERE source_id = 'src_d12a5240-6e65-48bc-89bb-e1f25c74f1e5'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_cd88b332-b24b-4597-9eae-99058d39c4f6' AND revision = sources.revision + 1);--> statement-breakpoint
-- The 8 whose notes hold the whole post: the drain's embed article repeated its first 280 characters.
DELETE FROM source_articles
 WHERE extractor = 'valise-x-embed-1' AND revision = 1
   AND source_id IN (
  'src_a6537275-eea1-4753-ab72-1e616a24f83e',
  'src_90566910-5346-41df-bd81-f312da4621f1',
  'src_37b37f0c-37e4-49b6-8a75-252121631c82',
  'src_8d6877bf-198c-425e-974b-ed1f8e95916f',
  'src_b1aae030-9a4d-429c-a0fb-7c7134dbdf82',
  'src_954cb1ec-3bbb-4475-8ff2-4abe185d6a25',
  'src_ec118dc0-3f13-44b7-b302-47b991212dfb',
  'src_1bb6fdd2-9124-44ed-828f-73eb37268065')
   AND EXISTS (SELECT 1 FROM sources s WHERE s.source_id = source_articles.source_id AND s.revision = 1 AND trim(s.notes) <> '' AND instr(s.notes, 'X Article:') = 0);--> statement-breakpoint
UPDATE sources SET enrichment_due_at = 0
 WHERE archived_at IS NULL
   AND source_id IN (
  'src_a6537275-eea1-4753-ab72-1e616a24f83e',
  'src_90566910-5346-41df-bd81-f312da4621f1',
  'src_37b37f0c-37e4-49b6-8a75-252121631c82',
  'src_8d6877bf-198c-425e-974b-ed1f8e95916f',
  'src_b1aae030-9a4d-429c-a0fb-7c7134dbdf82',
  'src_954cb1ec-3bbb-4475-8ff2-4abe185d6a25',
  'src_ec118dc0-3f13-44b7-b302-47b991212dfb',
  'src_1bb6fdd2-9124-44ed-828f-73eb37268065')
   AND NOT EXISTS (SELECT 1 FROM source_articles a WHERE a.source_id = sources.source_id);
