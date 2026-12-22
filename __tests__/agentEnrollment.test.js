// Unit tests for the agent enrollment helper: the request body rules, the required tenant, and
// create-then-rekey only on agent_conflict. They mock fetch, so they need no Tozny environment.
jest.mock('cross-fetch')
const fetch = require('cross-fetch')
const crypto = require('crypto')
const Tozny = require('../node')
const AgentEnrollmentClient = require('../lib/identity/agentEnrollmentClient')
const {
  validateEnrollmentDetails,
  tenantIdFromSponsorToken,
  isAgentConflict,
} = require('../lib/identity/agentEnrollmentDetails')
const {
  AgentsApiError,
  AgentEnrollmentError,
} = require('../types/errors/identity')

const apiUrl = 'https://api.example.com'
const issuer = `${apiUrl}/v1/identity/agents/realm/acme`
const metadata = {
  issuer,
  token_endpoint: `${issuer}/token`,
  revocation_endpoint: `${issuer}/revoke`,
  registration_endpoint: `${issuer}/register`,
  challenge_endpoint: `${issuer}/challenge`,
}

const details = {
  application_id: 'teambots',
  tenant_id: 'org-1',
  agent_id: 'agent-planner',
  assurance_profile: 'high_assurance_workload',
  attester_id: 'kasm-vm-1',
  allowed_key_sources: ['public_key'],
  allowed_algs: ['ES256'],
  permissions: ['tool.read'],
}

function respond(status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body)
  fetch.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: { get: (name) => headers[name] || null },
    text: async () => text,
  })
}

const conflict = {
  error: 'invalid_authorization_details',
  error_description: 'agent_conflict: agent agent-planner already exists',
}

function tokenRequests() {
  return fetch.mock.calls
    .filter(([url]) => url === metadata.token_endpoint)
    .map(([, options]) => new URLSearchParams(options.body))
}

function sentDetails(form) {
  return JSON.parse(form.get('authorization_details'))[0]
}

function jwtClaims(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))
}

function sponsorToken(claims) {
  const part = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part(claims)}.sig`
}

function without(object, ...keys) {
  const copy = { ...object }
  for (const key of keys) delete copy[key]
  return copy
}

function refusal(fn) {
  try {
    fn()
  } catch (e) {
    return e
  }
  throw new Error('expected a refusal')
}

let privateJwk

beforeAll(async () => {
  if (!global.crypto) {
    global.crypto = crypto.webcrypto
  }
  await Tozny.crypto.randomKey()
  privateJwk = crypto
    .generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    .privateKey.export({ format: 'jwk' })
})

beforeEach(() => {
  fetch.mockReset()
})

describe('validateEnrollmentDetails', () => {
  it('returns a clean copy: trimmed and de-duplicated, without type', () => {
    const input = {
      ...details,
      type: 'urn:tozny:agent_enrollment',
      tenant_id: ' org-1 ',
      agent_id: ' agent-planner ',
      allowed_algs: ['ES256', 'ES256 '],
      permissions: ['tool.read', 'tool.read', 'tool.write'],
    }
    const clean = validateEnrollmentDetails(input)
    expect(clean).toEqual({
      ...details,
      permissions: ['tool.read', 'tool.write'],
    })
    expect(clean.type).toBeUndefined()
    expect(input.tenant_id).toBe(' org-1 ')
  })

  it.each([
    [{ tenant_id: undefined }, 'tenant_id'],
    [{ tenant_id: '   ' }, 'tenant_id'],
    [{ tenant_id: 42 }, 'tenant_id'],
    [{ application_id: '' }, 'application_id'],
    [{ agent_id: undefined }, 'agent_id'],
    [{ identifier: 'agent-other' }, 'agent_id'],
    [{ type: 'urn:other' }, 'type'],
    [{ actions: ['create', 'rekey'] }, 'actions'],
    [{ actions: ['delete'] }, 'actions'],
    [{ actions: 'create' }, 'actions'],
    [{ assurance_profile: 'gold' }, 'assurance_profile'],
    [{ assurance_profile: undefined }, 'assurance_profile'],
    [{ attester_id: undefined }, 'attester_id'],
    [{ jwks_uri_allowed: true }, 'jwks_uri_allowed'],
    [{ attestation_policy: { attester: 'other' } }, 'attester_id'],
    [{ attestation_policy: ['x'] }, 'attestation_policy'],
    [{ allowed_algs: ['RS256'] }, 'allowed_algs'],
    [{ signing_algs: ['PS256'] }, 'allowed_algs'],
    [{ allowed_key_sources: ['vault'] }, 'allowed_key_sources'],
    [{ permissions: ['tool.read', ''] }, 'permissions'],
    [{ permissions: 'tool.read' }, 'permissions'],
  ])('refuses %j (field %s)', (change, field) => {
    const error = refusal(() =>
      validateEnrollmentDetails({ ...details, ...change })
    )
    expect(error).toBeInstanceOf(AgentEnrollmentError)
    expect(error.code).toBe('invalid_enrollment_details')
    expect(error.field).toBe(field)
  })

  it('refuses details that are not an object', () => {
    for (const value of [undefined, null, 'x', []]) {
      expect(refusal(() => validateEnrollmentDetails(value)).field).toBe(
        'details'
      )
    }
  })

  it('accepts identifier, an attestation_policy, or a matching alias', () => {
    const rest = without(details, 'agent_id', 'attester_id')
    expect(
      validateEnrollmentDetails({
        ...rest,
        identifier: 'agent-planner',
        attestation_policy: { template: 'kasm' },
      })
    ).toMatchObject({ identifier: 'agent-planner' })
    expect(
      validateEnrollmentDetails({
        ...details,
        identifier: 'agent-planner',
        signing_algs: ['ES256'],
        attestation_policy: { attester: 'kasm-vm-1' },
      })
    ).toMatchObject({ agent_id: 'agent-planner', identifier: 'agent-planner' })
  })

  it('keeps the baseline profile free of attestation', () => {
    const baseline = without(details, 'attester_id')
    const clean = validateEnrollmentDetails({
      ...baseline,
      assurance_profile: 'baseline',
      jwks_uri_allowed: true,
      actions: ['rekey'],
    })
    expect(clean.actions).toEqual(['rekey'])
    expect(clean.attester_id).toBeUndefined()
    expect(
      refusal(() =>
        validateEnrollmentDetails({ ...details, assurance_profile: 'baseline' })
      ).field
    ).toBe('attester_id')
    expect(
      refusal(() =>
        validateEnrollmentDetails({
          ...baseline,
          assurance_profile: 'baseline',
          attestation_policy: { attester: 'x' },
        })
      ).field
    ).toBe('attestation_policy')
  })
})

describe('isAgentConflict', () => {
  const error = (code, message) =>
    new AgentsApiError({ status: 400 }, message, code)

  it('matches the agent_conflict reason IMS puts first', () => {
    expect(
      isAgentConflict(error(conflict.error, conflict.error_description))
    ).toBe(true)
    expect(
      isAgentConflict(error('invalid_authorization_details', 'agent_conflict'))
    ).toBe(true)
  })

  it('matches nothing else', () => {
    expect(isAgentConflict(error('invalid_grant', 'agent_conflict: x'))).toBe(
      false
    )
    expect(
      isAgentConflict(
        error(
          'invalid_authorization_details',
          'tenant_mismatch: agent_conflict'
        )
      )
    ).toBe(false)
    expect(
      isAgentConflict(
        error('invalid_authorization_details', 'agent_conflicts: x')
      )
    ).toBe(false)
    expect(
      isAgentConflict(
        error('invalid_authorization_details', 'agent x already exists')
      )
    ).toBe(false)
    expect(isAgentConflict(undefined)).toBe(false)
  })
})

describe('tenantIdFromSponsorToken', () => {
  it('reads a single organization ID', () => {
    expect(
      tenantIdFromSponsorToken(
        sponsorToken({ organization: { acme: { id: 'org-1' } } })
      )
    ).toBe('org-1')
  })

  it('is undefined for none, several, or a broken token', () => {
    expect(tenantIdFromSponsorToken(sponsorToken({}))).toBeUndefined()
    expect(
      tenantIdFromSponsorToken(
        sponsorToken({
          organization: { a: { id: 'org-1' }, b: { id: 'org-2' } },
        })
      )
    ).toBeUndefined()
    expect(
      tenantIdFromSponsorToken(sponsorToken({ organization: ['acme'] }))
    ).toBeUndefined()
    expect(
      tenantIdFromSponsorToken(sponsorToken({ organization: { acme: {} } }))
    ).toBeUndefined()
    expect(tenantIdFromSponsorToken('not-a-jwt')).toBeUndefined()
    expect(tenantIdFromSponsorToken(undefined)).toBeUndefined()
  })

  it('is reachable from the client class', () => {
    expect(AgentEnrollmentClient.tenantIdFromSponsorToken).toBe(
      tenantIdFromSponsorToken
    )
    expect(AgentEnrollmentClient.validateEnrollmentDetails).toBe(
      validateEnrollmentDetails
    )
    expect(AgentEnrollmentClient.isAgentConflict).toBe(isAgentConflict)
  })
})

describe('exchangeSponsorToken request body rules', () => {
  it('refuses an exchange without a tenant before sending anything', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    const noTenant = without(details, 'tenant_id')
    const failure = await client
      .exchangeSponsorToken({
        subjectToken: 'secret-sponsor-token',
        clientId: 'teambots',
        privateKey: privateJwk,
        details: noTenant,
      })
      .catch((e) => e)
    expect(failure).toBeInstanceOf(AgentEnrollmentError)
    expect(failure.field).toBe('tenant_id')
    expect(failure.message).not.toContain('secret-sponsor-token')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends the clean details, and asks a clientAssertion function for the issuer', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(200, { access_token: 'iat-1', expires_in: 900 })
    const clientAssertion = jest.fn(async () => 'a.b.c')
    await client.exchangeSponsorToken({
      subjectToken: 'sponsor-token',
      clientId: 'teambots',
      clientAssertion,
      details: {
        ...details,
        tenant_id: ' org-1 ',
        permissions: ['tool.read', 'tool.read'],
      },
    })
    expect(clientAssertion).toHaveBeenCalledWith(issuer)
    const [form] = tokenRequests()
    expect(form.get('client_assertion')).toBe('a.b.c')
    expect(sentDetails(form)).toEqual({
      type: 'urn:tozny:agent_enrollment',
      ...details,
    })
  })
})

describe('enrollAgent', () => {
  const base = () => ({
    subjectToken: 'secret-sponsor-token',
    clientId: 'teambots',
    privateKey: privateJwk,
    details,
  })

  it('creates the agent, and never asks about a re-key when the create works', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(200, {
      access_token: 'iat-1',
      expires_in: 900,
      authorization_details: [{}],
    })
    const canRekey = jest.fn()

    const result = await client.enrollAgent({ ...base(), canRekey })

    expect(result).toEqual({
      initialAccessToken: 'iat-1',
      expiresIn: 900,
      action: 'create',
      agentId: 'agent-planner',
      tenantId: 'org-1',
      authorizationDetails: [{}],
    })
    expect(canRekey).not.toHaveBeenCalled()
    const requests = tokenRequests()
    expect(requests).toHaveLength(1)
    expect(sentDetails(requests[0]).actions).toEqual(['create'])
  })

  it('re-keys on agent_conflict when the caller owns the agent, with a fresh assertion', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(400, conflict)
    respond(200, { access_token: 'iat-2', expires_in: 900 })
    const canRekey = jest.fn(async () => true)

    const result = await client.enrollAgent({ ...base(), canRekey })

    expect(result.action).toBe('rekey')
    expect(result.initialAccessToken).toBe('iat-2')
    expect(canRekey).toHaveBeenCalledWith({
      agentId: 'agent-planner',
      tenantId: 'org-1',
      applicationId: 'teambots',
    })
    const [create, rekey] = tokenRequests()
    expect(sentDetails(create).actions).toEqual(['create'])
    expect(sentDetails(rekey)).toEqual({
      type: 'urn:tozny:agent_enrollment',
      ...details,
      actions: ['rekey'],
    })
    expect(rekey.get('subject_token')).toBe('secret-sponsor-token')
    expect(jwtClaims(rekey.get('client_assertion')).jti).not.toBe(
      jwtClaims(create.get('client_assertion')).jti
    )
  })

  it.each([
    ['there is no canRekey', undefined],
    ['canRekey says no', jest.fn(async () => false)],
    ['canRekey answers something other than true', jest.fn(() => 'yes')],
  ])('never takes over an existing agent when %s', async (_why, canRekey) => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(400, conflict)

    const failure = await client
      .enrollAgent({ ...base(), canRekey })
      .catch((e) => e)

    expect(failure).toBeInstanceOf(AgentEnrollmentError)
    expect(failure.code).toBe('agent_conflict_unowned')
    expect(failure.status).toBe(409)
    expect(failure.cause).toBeInstanceOf(AgentsApiError)
    expect(failure.cause.code).toBe('invalid_authorization_details')
    expect(failure.message).not.toContain('secret-sponsor-token')
    expect(tokenRequests()).toHaveLength(1)
  })

  it.each([
    [
      'sponsor not entitled',
      {
        error: 'invalid_grant',
        error_description: 'sponsor_not_entitled: no manage-agents',
      },
    ],
    [
      'tenant mismatch',
      {
        error: 'invalid_authorization_details',
        error_description: 'tenant_mismatch: the tenant does not match',
      },
    ],
    [
      'conflict wording without the reason',
      {
        error: 'invalid_authorization_details',
        error_description: 'agent agent-planner already exists',
      },
    ],
  ])(
    'throws other refusals as they are, without a re-key (%s)',
    async (_why, body) => {
      const client = new AgentEnrollmentClient(apiUrl, 'acme')
      respond(200, metadata)
      respond(400, body)
      const canRekey = jest.fn(async () => true)

      const failure = await client
        .enrollAgent({ ...base(), canRekey })
        .catch((e) => e)

      expect(failure).toBeInstanceOf(AgentsApiError)
      expect(failure.code).toBe(body.error)
      expect(canRekey).not.toHaveBeenCalled()
      expect(tokenRequests()).toHaveLength(1)
    }
  )

  it('throws a refused re-key as it is', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(400, conflict)
    respond(400, {
      error: 'invalid_authorization_details',
      error_description:
        'application_not_allowed: agent agent-planner was registered by another application',
    })

    const failure = await client
      .enrollAgent({ ...base(), canRekey: async () => true })
      .catch((e) => e)

    expect(failure).toBeInstanceOf(AgentsApiError)
    expect(failure.message).toMatch(/^application_not_allowed/)
    expect(tokenRequests()).toHaveLength(2)
  })

  it('refuses bad requests before sending anything', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    const noTenant = without(details, 'tenant_id')

    const noTenantFailure = await client
      .enrollAgent({ ...base(), details: noTenant })
      .catch((e) => e)
    expect(noTenantFailure.field).toBe('tenant_id')

    const actionsFailure = await client
      .enrollAgent({ ...base(), details: { ...details, actions: ['rekey'] } })
      .catch((e) => e)
    expect(actionsFailure).toBeInstanceOf(AgentEnrollmentError)
    expect(actionsFailure.field).toBe('actions')

    await expect(
      client.enrollAgent({
        ...base(),
        privateKey: undefined,
        clientAssertion: 'a.b.c',
      })
    ).rejects.toThrow(/clientAssertion function/)

    expect(fetch).not.toHaveBeenCalled()
  })

  it('accepts a clientAssertion function and calls it once per exchange', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(400, conflict)
    respond(200, { access_token: 'iat-2' })
    let n = 0
    const clientAssertion = jest.fn(async () => `a.b.${++n}`)

    await client.enrollAgent({
      ...base(),
      privateKey: undefined,
      clientAssertion,
      canRekey: () => true,
    })

    expect(clientAssertion).toHaveBeenCalledTimes(2)
    expect(tokenRequests().map((f) => f.get('client_assertion'))).toEqual([
      'a.b.1',
      'a.b.2',
    ])
  })
})
