ALTER TABLE `mcp_calls` ADD `trace_id` text;--> statement-breakpoint
ALTER TABLE `mcp_calls` ADD `span_id` text;--> statement-breakpoint
ALTER TABLE `mcp_calls` ADD `parent_span_id` text;--> statement-breakpoint
ALTER TABLE `mcp_calls` ADD `jsonrpc_id` text;--> statement-breakpoint
ALTER TABLE `mcp_calls` ADD `protocol_version` text;