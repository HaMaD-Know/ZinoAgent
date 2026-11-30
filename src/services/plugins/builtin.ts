import type { PluginManifest } from './manifest';

/** Built-in plugin manifests (same format users can install). */
export const BUILTIN_PLUGINS: PluginManifest[] = [
  {
    schema: 'zino-plugin/1',
    id: 'github',
    name: 'GitHub',
    description: 'Repositories, files, issues and pull requests. The token is also used by `git push/pull` in the terminal.',
    baseUrl: 'https://api.github.com',
    auth: { type: 'bearer', label: 'Personal access token', help: 'github.com → Settings → Developer settings → Fine-grained tokens.' },
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    test: { path: '/user' },
    tools: [
      { name: 'whoami', description: 'The authenticated GitHub user.', method: 'GET', path: '/user', parameters: { type: 'object', properties: {} }, pick: ['login', 'name', 'public_repos'] },
      {
        name: 'list_repos', description: 'List the user’s repositories.', method: 'GET', path: '/user/repos',
        parameters: { type: 'object', properties: { per_page: { type: 'number', description: 'Max 100' }, sort: { type: 'string', enum: ['updated', 'created', 'pushed', 'full_name'] } } },
        pick: ['full_name', 'description', 'private', 'default_branch', 'updated_at', 'html_url'],
      },
      {
        name: 'get_file', description: 'Read a file or list a directory in a repository.', method: 'GET', path: '/repos/{owner}/{repo}/contents/{path}',
        parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, path: { type: 'string' }, ref: { type: 'string', description: 'Branch or commit' } }, required: ['owner', 'repo', 'path'] },
        pick: ['name', 'path', 'type', 'size', 'content', 'encoding', 'html_url'],
      },
      {
        name: 'list_issues', description: 'List issues in a repository.', method: 'GET', path: '/repos/{owner}/{repo}/issues',
        parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, state: { type: 'string', enum: ['open', 'closed', 'all'] } }, required: ['owner', 'repo'] },
        pick: ['number', 'title', 'state', 'user', 'html_url', 'created_at'],
      },
      {
        name: 'create_issue', description: 'Create an issue (asks for confirmation).', method: 'POST', path: '/repos/{owner}/{repo}/issues',
        parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' } }, required: ['owner', 'repo', 'title'] },
        pick: ['number', 'html_url'],
      },
    ],
    commands: [{ name: 'gh', help: 'GitHub: gh whoami · gh repos · gh issues <owner> <repo>', subcommands: { whoami: { tool: 'whoami' }, repos: { tool: 'list_repos' }, issues: { tool: 'list_issues', args: ['owner', 'repo'] } } }],
  },
  {
    schema: 'zino-plugin/1',
    id: 'cloudflare',
    name: 'Cloudflare',
    description: 'Verify tokens, list zones, DNS records, Workers and Pages projects.',
    baseUrl: 'https://api.cloudflare.com/client/v4',
    auth: { type: 'bearer', label: 'API token', help: 'dash.cloudflare.com → My Profile → API Tokens.' },
    test: { path: '/user/tokens/verify' },
    tools: [
      { name: 'verify_token', description: 'Verify the API token.', method: 'GET', path: '/user/tokens/verify', parameters: { type: 'object', properties: {} } },
      { name: 'list_zones', description: 'List zones (domains).', method: 'GET', path: '/zones', parameters: { type: 'object', properties: { name: { type: 'string' } } } },
      {
        name: 'list_dns', description: 'List DNS records of a zone.', method: 'GET', path: '/zones/{zone_id}/dns_records',
        parameters: { type: 'object', properties: { zone_id: { type: 'string' } }, required: ['zone_id'] },
      },
      {
        name: 'list_workers', description: 'List Workers scripts of an account.', method: 'GET', path: '/accounts/{account_id}/workers/scripts',
        parameters: { type: 'object', properties: { account_id: { type: 'string' } }, required: ['account_id'] },
      },
      {
        name: 'list_pages', description: 'List Pages projects of an account.', method: 'GET', path: '/accounts/{account_id}/pages/projects',
        parameters: { type: 'object', properties: { account_id: { type: 'string' } }, required: ['account_id'] },
      },
      { name: 'list_accounts', description: 'List accounts the token can access.', method: 'GET', path: '/accounts', parameters: { type: 'object', properties: {} } },
    ],
    commands: [{ name: 'cf', help: 'Cloudflare: cf verify · cf zones · cf accounts · cf dns <zone_id>', subcommands: { verify: { tool: 'verify_token' }, zones: { tool: 'list_zones' }, accounts: { tool: 'list_accounts' }, dns: { tool: 'list_dns', args: ['zone_id'] } } }],
  },
];
