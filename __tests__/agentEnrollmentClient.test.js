// Unit tests for the agent enrollment OAuth client. They mock fetch, so they need no Tozny
// environment.
jest.mock('cross-fetch')
const fetch = require('cross-fetch')
const crypto = require('crypto')
const Tozny = require('../node')
const AgentEnrollmentClient = require('../lib/identity/agentEnrollmentClient')
const { AgentsApiError } = require('../types/errors/identity')

const apiUrl = 'https://api.example.com'
const validDetails = {
  application_id: 'teambots',
  tenant_id: 'org-1',
  agent_id: 'agent-planner',
  assurance_profile: 'baseline',
}
const issuer = `${apiUrl}/v1/identity/agents/realm/acme`
const metadata = {
  issuer,
  token_endpoint: `${issuer}/token`,
  revocation_endpoint: `${issuer}/revoke`,
  registration_endpoint: `${issuer}/register`,
  challenge_endpoint: `${issuer}/challenge`,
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

function call(index) {
  const [url, options] = fetch.mock.calls[index]
  return { url, ...options }
}

let privateJwk
let publicKey

beforeAll(async () => {
  // Some Jest environments don't expose Web Crypto as a global; Node always has it.
  if (!global.crypto) {
    global.crypto = crypto.webcrypto
  }
  await Tozny.crypto.randomKey()
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  privateJwk = pair.privateKey.export({ format: 'jwk' })
  publicKey = pair.publicKey
})

beforeEach(() => {
  fetch.mockReset()
})

describe('AgentEnrollmentClient', () => {
  it('requires an API URL and a realm', () => {
    expect(() => new AgentEnrollmentClient('', 'acme')).toThrow()
    expect(() => new AgentEnrollmentClient(apiUrl, '')).toThrow()
  })

  it('finds metadata at the RFC 8414 URL, then under the issuer, and caches it', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(404, { error: 'not_found' })
    respond(200, metadata)
    await expect(client.getMetadata()).resolves.toEqual(metadata)
    expect(call(0).url).toBe(
      `${apiUrl}/.well-known/oauth-authorization-server/v1/identity/agents/realm/acme`
    )
    expect(call(1).url).toBe(`${issuer}/.well-known/oauth-authorization-server`)
    await client.getMetadata()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('signs an ES256 client assertion Identity Service can verify', async () => {
    const assertion = await AgentEnrollmentClient.buildClientAssertion({
      clientId: 'teambots',
      privateKey: privateJwk,
      audience: issuer,
    })
    const [header, payload, signature] = assertion.split('.')
    expect(JSON.parse(Buffer.from(header, 'base64url'))).toEqual({
      alg: 'ES256',
      typ: 'JWT',
    })
    const claims = JSON.parse(Buffer.from(payload, 'base64url'))
    expect(claims).toMatchObject({
      iss: 'teambots',
      sub: 'teambots',
      aud: issuer,
    })
    expect(claims.exp - claims.iat).toBe(60)
    expect(claims.jti).toMatch(/^[0-9a-f]{32}$/)
    const valid = crypto.verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
    expect(valid).toBe(true)
    const other = await AgentEnrollmentClient.buildClientAssertion({
      clientId: 'teambots',
      privateKey: privateJwk,
      audience: issuer,
    })
    expect(
      JSON.parse(Buffer.from(other.split('.')[1], 'base64url')).jti
    ).not.toBe(claims.jti)
  })

  it('exchanges a sponsor token for an initial access token', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(200, {
      access_token: 'iat-1',
      token_type: 'Bearer',
      expires_in: 900,
    })

    const result = await client.exchangeSponsorToken({
      subjectToken: 'sponsor-token',
      clientId: 'teambots',
      privateKey: privateJwk,
      details: {
        application_id: 'teambots',
        tenant_id: 'org-1',
        agent_id: 'agent-planner',
        assurance_profile: 'high_assurance_workload',
        attester_id: 'kasm-vm-1',
      },
    })

    expect(result.access_token).toBe('iat-1')
    const request = call(1)
    expect(request.url).toBe(metadata.token_endpoint)
    expect(request.method).toBe('POST')
    expect(request.headers['Content-Type']).toBe(
      'application/x-www-form-urlencoded'
    )
    const form = new URLSearchParams(request.body)
    expect(form.get('grant_type')).toBe(
      'urn:ietf:params:oauth:grant-type:token-exchange'
    )
    expect(form.get('subject_token')).toBe('sponsor-token')
    expect(form.get('resource')).toBe(metadata.registration_endpoint)
    expect(form.get('client_id')).toBe('teambots')
    expect(form.get('client_assertion_type')).toBe(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
    )
    expect(form.get('client_assertion').split('.')).toHaveLength(3)
    expect(JSON.parse(form.get('authorization_details'))).toEqual([
      {
        type: 'urn:tozny:agent_enrollment',
        application_id: 'teambots',
        tenant_id: 'org-1',
        agent_id: 'agent-planner',
        assurance_profile: 'high_assurance_workload',
        attester_id: 'kasm-vm-1',
      },
    ])
  })

  it('rejects with the OAuth error code and description, never the token', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(400, {
      error: 'invalid_grant',
      error_description: 'sponsor_not_entitled: the sponsor is disabled',
    })
    const failure = await client
      .exchangeSponsorToken({
        subjectToken: 'secret-sponsor-token',
        clientId: 'teambots',
        privateKey: privateJwk,
        details: validDetails,
      })
      .catch((e) => e)
    expect(failure).toBeInstanceOf(AgentsApiError)
    expect(failure.status).toBe(400)
    expect(failure.code).toBe('invalid_grant')
    expect(failure.message).toBe(
      'sponsor_not_entitled: the sponsor is disabled'
    )
    expect(failure.message).not.toContain('secret-sponsor-token')
  })

  it('needs client credentials and a sponsor token', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    await expect(
      client.exchangeSponsorToken({ details: validDetails })
    ).rejects.toThrow(/subjectToken/)
    respond(200, metadata)
    await expect(
      client.exchangeSponsorToken({
        subjectToken: 's',
        clientId: 'teambots',
        details: validDetails,
      })
    ).rejects.toThrow(/clientAssertion/)
  })

  it('revokes an initial access token', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(200, undefined)
    await client.revokeInitialAccessToken({
      token: 'iat-1',
      clientId: 'teambots',
      clientAssertion: 'a.b.c',
    })
    const request = call(1)
    expect(request.url).toBe(metadata.revocation_endpoint)
    const form = new URLSearchParams(request.body)
    expect(form.get('token')).toBe('iat-1')
    expect(form.get('client_assertion')).toBe('a.b.c')
  })

  it('gets an attestation challenge', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(200, { attestation_challenge: 'ch-1' })
    await expect(client.getChallenge()).resolves.toBe('ch-1')
    expect(call(1).url).toBe(metadata.challenge_endpoint)
    expect(call(1).method).toBe('POST')
  })

  it('registers a baseline agent, retrying once with the DPoP nonce', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(
      400,
      { error: 'use_dpop_nonce', error_description: 'nonce_invalid' },
      { 'DPoP-Nonce': 'n-1' }
    )
    respond(201, { client_id: 'agent-planner' })
    const dpop = jest.fn(async (nonce) => `proof-${nonce}`)

    const info = await client.register({
      initialAccessToken: 'iat-1',
      metadata: { client_name: 'planner' },
      dpop,
    })

    expect(info.client_id).toBe('agent-planner')
    expect(dpop.mock.calls).toEqual([[undefined], ['n-1']])
    expect(call(1).headers.DPoP).toBe('proof-undefined')
    expect(call(2).headers.DPoP).toBe('proof-n-1')
    expect(call(2).headers.Authorization).toBe('Bearer iat-1')
    expect(call(2).url).toBe(metadata.registration_endpoint)
    expect(JSON.parse(call(2).body)).toEqual({ client_name: 'planner' })
  })

  it('registers an attested agent, retrying once with a fresh challenge', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(200, { attestation_challenge: 'ch-1' })
    respond(
      400,
      {
        error: 'use_attestation_challenge',
        error_description: 'challenge_invalid',
      },
      { 'OAuth-Client-Attestation-Challenge': 'ch-2' }
    )
    respond(201, { client_id: 'agent-planner' })
    const attestation = jest.fn(async (challenge) => ({
      attestation: `att-${challenge}`,
      pop: `pop-${challenge}`,
    }))

    await client.register({
      initialAccessToken: 'iat-1',
      metadata: {},
      attestation,
    })

    expect(attestation.mock.calls).toEqual([['ch-1'], ['ch-2']])
    expect(call(3).headers['OAuth-Client-Attestation']).toBe('att-ch-2')
    expect(call(3).headers['OAuth-Client-Attestation-PoP']).toBe('pop-ch-2')
    expect(call(3).headers.DPoP).toBeUndefined()
  })

  it('does not retry other registration errors', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    respond(200, metadata)
    respond(401, { error: 'invalid_token', error_description: 'token_invalid' })
    const failure = await client
      .register({
        initialAccessToken: 'iat-1',
        metadata: {},
        dpop: async () => 'p',
      })
      .catch((e) => e)
    expect(failure.code).toBe('invalid_token')
    expect(failure.status).toBe(401)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('needs a way to prove possession of the key', async () => {
    const client = new AgentEnrollmentClient(apiUrl, 'acme')
    await expect(
      client.register({ initialAccessToken: 'iat-1', metadata: {} })
    ).rejects.toThrow(/dpop/)
  })
})
