"""The MCP services people can connect, checked against each service's public sign-in settings."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Service:
    """One MCP service in the catalog.

    Fields:
        key: Short id, also the MCP server's name inside AgentOS.
        name: The name people know.
        url: The service's MCP address.
        sign_in: True when each person signs in with their own account (OAuth).
        category: Where it is listed on the Connections page.
        about: What the agent can do with it, in a few words.
        app_id: For services that do not let apps register themselves: the variable in .env
            with the id of the app registered with them.
        app_secret: The variable in .env with that app's secret.
        permissions: What signing in asks the person to allow (OAuth scopes); empty asks for
            what the server says it needs.
    """

    key: str
    name: str
    url: str
    sign_in: bool
    category: str
    about: str
    app_id: str = ""
    app_secret: str = ""
    permissions: tuple[str, ...] = ()


SERVICES: tuple[Service, ...] = (
    Service("notion", "Notion", "https://mcp.notion.com/mcp", True, "Work", "Search, read and write pages and databases"),
    Service("linear", "Linear", "https://mcp.linear.app/mcp", True, "Work", "Find, create and update issues and projects"),
    Service("atlassian", "Jira & Confluence", "https://mcp.atlassian.com/v1/mcp", True, "Work", "Jira issues and Confluence pages"),
    Service("monday", "monday.com", "https://mcp.monday.com/mcp", True, "Work", "Boards, items and updates"),
    Service("airtable", "Airtable", "https://mcp.airtable.com/mcp", True, "Work", "Bases, tables and records"),
    Service("granola", "Granola", "https://mcp.granola.ai/mcp", True, "Work", "Meeting notes and transcripts"),
    Service("intercom", "Intercom", "https://mcp.intercom.com/mcp", True, "Work", "Customer conversations and contacts"),
    Service("zapier", "Zapier", "https://mcp.zapier.com/api/mcp/mcp", True, "Work", "Run the actions you set up in Zapier"),
    Service(
        "github", "GitHub", "https://api.githubcopilot.com/mcp/", True, "Developer",
        "Repositories, issues and pull requests",
        app_id="GITHUB_APP_ID", app_secret="GITHUB_APP_SECRET", permissions=("repo", "read:org"),
    ),
    Service("sentry", "Sentry", "https://mcp.sentry.dev/mcp", True, "Developer", "Errors, issues and releases"),
    Service("vercel", "Vercel", "https://mcp.vercel.com", True, "Developer", "Projects, deployments and logs"),
    Service("netlify", "Netlify", "https://netlify-mcp.netlify.app/mcp", True, "Developer", "Sites and deploys"),
    Service("cloudflare", "Cloudflare", "https://bindings.mcp.cloudflare.com/mcp", True, "Developer", "Workers, KV, R2 and D1"),
    Service("supabase", "Supabase", "https://mcp.supabase.com/mcp", True, "Developer", "Projects, databases and SQL"),
    Service("neon", "Neon", "https://mcp.neon.tech/mcp", True, "Developer", "Postgres projects, branches and SQL"),
    Service("prisma", "Prisma Postgres", "https://mcp.prisma.io/mcp", True, "Developer", "Databases and backups"),
    Service("semgrep", "Semgrep", "https://mcp.semgrep.ai/mcp", True, "Developer", "Scan code for security problems"),
    Service("jam", "Jam", "https://mcp.jam.dev/mcp", True, "Developer", "Bug reports with logs and recordings"),
    Service("figma", "Figma", "https://mcp.figma.com/mcp", True, "Design", "Read designs, frames and components"),
    Service("canva", "Canva", "https://mcp.canva.com/mcp", True, "Design", "Find, create and export designs"),
    Service("webflow", "Webflow", "https://mcp.webflow.com/mcp", True, "Design", "Sites, pages and CMS items"),
    Service("wix", "Wix", "https://mcp.wix.com/mcp", True, "Design", "Sites, bookings and stores"),
    Service("paypal", "PayPal", "https://mcp.paypal.com/mcp", True, "Payments", "Invoices, orders and transactions"),
    Service("square", "Square", "https://mcp.squareup.com/mcp", True, "Payments", "Payments, orders and customers"),
    Service("deepwiki", "DeepWiki", "https://mcp.deepwiki.com/mcp", False, "Knowledge", "Ask about any public GitHub repository"),
    Service("context7", "Context7", "https://mcp.context7.com/mcp", False, "Knowledge", "Up-to-date docs for code libraries"),
    Service("exa", "Exa Search", "https://mcp.exa.ai/mcp", False, "Knowledge", "Search the web"),
    Service("cloudflare_docs", "Cloudflare Docs", "https://docs.mcp.cloudflare.com/mcp", False, "Knowledge", "Search Cloudflare's documentation"),
    Service("huggingface", "Hugging Face", "https://huggingface.co/mcp", False, "Knowledge", "Models, datasets and papers"),
)

BY_KEY: dict[str, Service] = {s.key: s for s in SERVICES}
