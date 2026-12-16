// Unit tests for the Agents and Tools API client. They mock fetch, so they need no
// Tozny environment.
jest.mock('cross-fetch')
const fetch = require('cross-fetch')
const Tozny = require('../node')
const AgentsClient = require('../lib/identity/agentsClient')
const { AgentsApiError } = require('../types/errors/identity')
const { RequestError } = require('../types/errors/general')

const apiUrl = 'https://api.example.com'
const base = `${apiUrl}/v1/identity/agents/realm/acme`

function respond(status, body, statusText = '') {
  const text =
    body === undefined
      ? ''
      : typeof body === 'string'
      ? body
      : JSON.stringify(body)
  fetch.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => text,
  })
}

function lastCall() {
  const [url, options] = fetch.mock.calls[fetch.mock.calls.length - 1]
  return { url, ...options }
}

let client

// Loading the SDK starts libsodium, which initializes asynchronously. Wait for it, so it
// doesn't finish after Jest has torn down the environment.
beforeAll(() => Tozny.crypto.randomKey())

beforeEach(() => {
  client = new AgentsClient(apiUrl, 'acme', async () => 'token-1')
})

describe('AgentsClient', () => {
  it('requires an API URL, a realm and a token', () => {
    expect(() => new AgentsClient('', 'acme', 'token')).toThrow()
    expect(() => new AgentsClient(apiUrl, '', 'token')).toThrow()
    expect(() => new AgentsClient(apiUrl, 'acme')).toThrow()
  })

  it('sends a bearer token and unwraps the agent list', async () => {
    const agents = [{ agent_id: 'agent-a' }]
    respond(200, { agents })

    await expect(client.listAgents()).resolves.toEqual(agents)

    const call = lastCall()
    expect(call.url).toBe(`${base}/agents?first=0&max=100`)
    expect(call.method).toBe('GET')
    expect(call.headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Bearer token-1',
    })
    expect(call.body).toBeUndefined()
  })

  it('accepts a token string and trims trailing slashes from the API URL', async () => {
    const other = new AgentsClient(`${apiUrl}//`, 'Acme Realm', 'token-2')
    respond(200, { agents: [] })

    await other.listAgents(20, 10)

    const call = lastCall()
    expect(call.url).toBe(
      `${apiUrl}/v1/identity/agents/realm/Acme%20Realm/agents?first=20&max=10`
    )
    expect(call.headers.Authorization).toBe('Bearer token-2')
  })

  it('leaves out the Authorization header when the token function returns nothing', async () => {
    const anonymous = new AgentsClient(apiUrl, 'acme', () => undefined)
    respond(200, { tool_servers: [] })

    await anonymous.listToolServers()

    expect(lastCall().headers.Authorization).toBeUndefined()
  })

  it('posts JSON bodies', async () => {
    const request = {
      agent_id: 'agent-a',
      name: 'Agent A',
      owner: 'user-1',
      risk_tier: 'low',
      key_source: { type: 'jwks_url', jwks_url: 'https://a.example.com/jwks' },
    }
    respond(201, { ...request, status: 'active' })

    await expect(client.createAgent(request)).resolves.toMatchObject({
      status: 'active',
    })

    const call = lastCall()
    expect(call.url).toBe(`${base}/agents`)
    expect(call.method).toBe('POST')
    expect(call.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(call.body)).toEqual(request)
  })

  it.each([
    ['getAgent', ['a/b'], 'GET', '/agents/a%2Fb', undefined],
    ['updateAgent', ['a', { name: 'B' }], 'PATCH', '/agents/a', { name: 'B' }],
    ['suspendAgent', ['a'], 'POST', '/agents/a/suspend', undefined],
    ['resumeAgent', ['a'], 'POST', '/agents/a/resume', undefined],
    [
      'setAgentKeys',
      ['a', { type: 'spiffe', spiffe_id: 'spiffe://x/y' }, 'ES256'],
      'PUT',
      '/agents/a/keys',
      {
        key_source: { type: 'spiffe', spiffe_id: 'spiffe://x/y' },
        signing_alg: 'ES256',
      },
    ],
    ['getAgentPermissions', ['a'], 'GET', '/agents/a/permissions', undefined],
    [
      'setAgentPermissions',
      ['a', ['calendar:write']],
      'PUT',
      '/agents/a/permissions',
      { permissions: ['calendar:write'] },
    ],
    [
      'decideApproval',
      ['a', 7, 'approve'],
      'POST',
      '/agents/a/approvals/7',
      { decision: 'approve' },
    ],
    ['getToolServer', ['calendar'], 'GET', '/tool-servers/calendar', undefined],
    [
      'createToolServer',
      [
        {
          server_id: 'calendar',
          name: 'Calendar',
          url: 'https://c.example.com',
        },
      ],
      'POST',
      '/tool-servers',
      { server_id: 'calendar', name: 'Calendar', url: 'https://c.example.com' },
    ],
    [
      'updateToolServer',
      ['calendar', { name: 'Cal' }],
      'PATCH',
      '/tool-servers/calendar',
      { name: 'Cal' },
    ],
    [
      'importToolPermissions',
      ['calendar'],
      'POST',
      '/tool-servers/calendar/import',
      undefined,
    ],
    [
      'createToolPermission',
      [
        'calendar',
        { name: 'Write', consent_text: 'Write your calendar', risk: 'high' },
      ],
      'POST',
      '/tool-servers/calendar/permissions',
      { name: 'Write', consent_text: 'Write your calendar', risk: 'high' },
    ],
    [
      'updateToolPermission',
      ['calendar', 'calendar:write', { needs_review: false }],
      'PATCH',
      '/tool-servers/calendar/permissions/calendar%3Awrite',
      { needs_review: false },
    ],
  ])('%s sends its request', async (method, args, httpMethod, path, body) => {
    respond(200, { ok: true })

    await expect(client[method](...args)).resolves.toEqual({ ok: true })

    const call = lastCall()
    expect(call.method).toBe(httpMethod)
    expect(call.url).toBe(base + path)
    if (body === undefined) {
      expect(call.body).toBeUndefined()
    } else {
      expect(JSON.parse(call.body)).toEqual(body)
    }
  })

  it.each([
    ['deleteAgent', ['a'], '/agents/a'],
    ['deleteToolServer', ['calendar'], '/tool-servers/calendar'],
    [
      'deleteToolPermission',
      ['calendar', 'calendar:write'],
      '/tool-servers/calendar/permissions/calendar%3Awrite',
    ],
  ])(
    '%s sends DELETE and resolves to undefined on 204',
    async (method, args, path) => {
      respond(204)

      await expect(client[method](...args)).resolves.toBeUndefined()

      const call = lastCall()
      expect(call.method).toBe('DELETE')
      expect(call.url).toBe(base + path)
    }
  )

  it('unwraps approvals and filters them by status', async () => {
    const approvals = [{ id: 1, status: 'pending' }]
    respond(200, { approvals })

    await expect(client.listAgentApprovals('a', 'pending')).resolves.toEqual(
      approvals
    )
    expect(lastCall().url).toBe(`${base}/agents/a/approvals?status=pending`)

    respond(200, { approvals: [] })
    await client.listAgentApprovals('a')
    expect(lastCall().url).toBe(`${base}/agents/a/approvals`)
  })

  it('unwraps events, tool servers and tool permissions', async () => {
    respond(200, { events: [{ id: 1 }] })
    await expect(client.listAgentEvents('a', 5)).resolves.toEqual([{ id: 1 }])
    expect(lastCall().url).toBe(`${base}/agents/a/events?limit=5`)

    respond(200, { tool_servers: [{ server_id: 'calendar' }] })
    await expect(client.listToolServers()).resolves.toEqual([
      { server_id: 'calendar' },
    ])
    expect(lastCall().url).toBe(`${base}/tool-servers`)

    respond(200, { permissions: [{ permission_id: 'calendar:read' }] })
    await expect(client.listToolPermissions('calendar')).resolves.toEqual([
      { permission_id: 'calendar:read' },
    ])
    expect(lastCall().url).toBe(`${base}/tool-servers/calendar/permissions`)
  })

  it('lists the permissions of every tool server', async () => {
    respond(200, {
      tool_servers: [{ server_id: 'calendar' }, { server_id: 'mail' }],
    })
    respond(200, {
      server_id: 'calendar',
      permissions: [{ permission_id: 'calendar:read' }],
    })
    respond(200, { server_id: 'mail' })

    await expect(client.listAllToolPermissions()).resolves.toEqual([
      { permission_id: 'calendar:read' },
    ])
  })

  it('rejects with an AgentsApiError carrying the status, code and message', async () => {
    respond(
      409,
      { error: 'agent_exists', message: 'Agent agent-a already exists' },
      'Conflict'
    )

    const error = await client.getAgent('agent-a').catch((e) => e)

    expect(error).toBeInstanceOf(AgentsApiError)
    expect(error).toBeInstanceOf(RequestError)
    expect(error.status).toBe(409)
    expect(error.code).toBe('agent_exists')
    expect(error.message).toBe('Agent agent-a already exists')
    expect(error.response.status).toBe(409)
  })

  it('uses the body text, then the status text, as the message of a non-JSON error', async () => {
    respond(502, 'Bad gateway from proxy', 'Bad Gateway')
    let error = await client.listToolServers().catch((e) => e)
    expect(error.message).toBe('Bad gateway from proxy')
    expect(error.code).toBeUndefined()

    respond(403, undefined, 'Forbidden')
    error = await client.listToolServers().catch((e) => e)
    expect(error.status).toBe(403)
    expect(error.message).toBe('Forbidden')
  })
})

describe('SDK exports', () => {
  it('exposes AgentsClient on the identity namespace', () => {
    expect(Tozny.identity.AgentsClient).toBe(AgentsClient)
  })

  it('makes a client for a realm, using its API URL and lowercased name', async () => {
    const realm = new Tozny.identity.Realm('Acme', 'account', '', apiUrl)
    const realmClient = realm.agentsClient('token-3')
    respond(200, { agents: [] })

    await realmClient.listAgents()

    expect(realmClient).toBeInstanceOf(AgentsClient)
    expect(lastCall().url).toBe(`${base}/agents?first=0&max=100`)
    expect(lastCall().headers.Authorization).toBe('Bearer token-3')
  })
  describe('agent enrollment management', () => {
    it('adds and removes one permission', async () => {
      respond(200, { tool_servers: [], pending_approval: [] })
      await client.addAgentPermissions('agent-a', ['calendar:read'])
      let call = lastCall()
      expect(call.url).toBe(`${base}/agents/agent-a/permissions`)
      expect(call.method).toBe('POST')
      expect(JSON.parse(call.body)).toEqual({ permissions: ['calendar:read'] })

      respond(204)
      await client.removeAgentPermission('agent-a', 'calendar:read')
      call = lastCall()
      expect(call.url).toBe(
        `${base}/agents/agent-a/permissions/calendar%3Aread`
      )
      expect(call.method).toBe('DELETE')
    })

    it('manages applications', async () => {
      respond(200, { applications: [{ application_id: 'teambots' }] })
      await expect(client.listApplications()).resolves.toEqual([
        { application_id: 'teambots' },
      ])
      expect(lastCall().url).toBe(`${base}/applications`)

      respond(201, { application_id: 'teambots' })
      await client.createApplication({
        application_id: 'teambots',
        allowed_profiles: ['baseline'],
        login_client_ids: ['teambots-web'],
      })
      expect(lastCall().method).toBe('POST')
      expect(JSON.parse(lastCall().body).login_client_ids).toEqual([
        'teambots-web',
      ])

      respond(200, { application_id: 'teambots' })
      await client.updateApplication('teambots', { status: 'disabled' })
      expect(lastCall().url).toBe(`${base}/applications/teambots`)
      expect(lastCall().method).toBe('PATCH')

      respond(204)
      await client.disableApplication('teambots')
      expect(lastCall().method).toBe('DELETE')
    })

    it('manages attesters', async () => {
      respond(200, { attesters: [] })
      await client.listAttesters()
      expect(lastCall().url).toBe(`${base}/attesters`)

      respond(201, { attester_id: 'kasm-vm-1' })
      await client.createAttester({
        attester_id: 'kasm-vm-1',
        kind: 'docker-host',
        jwks: { keys: [] },
      })
      expect(lastCall().method).toBe('POST')

      respond(200, { flagged_agents: [], suspended_agents: [] })
      await client.revokeAttester('kasm-vm-1', { suspendAgents: true })
      expect(lastCall().url).toBe(
        `${base}/attesters/kasm-vm-1?suspend_agents=true`
      )
      expect(lastCall().method).toBe('DELETE')
    })

    it('lists, reads and revokes enrollments', async () => {
      respond(200, { enrollments: [{ enrollment_id: 7 }] })
      await expect(
        client.listEnrollments({ state: 'pending', agentId: 'agent-a' })
      ).resolves.toEqual([{ enrollment_id: 7 }])
      const url = new URL(lastCall().url)
      expect(url.pathname).toBe(
        '/v1/identity/agents/realm/acme/agents/enrollments'
      )
      expect(url.searchParams.get('state')).toBe('pending')
      expect(url.searchParams.get('agent_id')).toBe('agent-a')

      respond(200, { enrollment_id: 7 })
      await client.getEnrollment(7)
      expect(lastCall().url).toBe(`${base}/agents/enrollments/7`)

      respond(204)
      await client.revokeEnrollment(7)
      expect(lastCall().method).toBe('DELETE')
    })
  })
})
