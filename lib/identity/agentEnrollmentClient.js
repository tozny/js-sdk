/* global self, window */
const fetch = require('cross-fetch')
const { base64url } = require('rfc4648')
const { AgentsApiError } = require('../../types/errors/identity')

const GRANT_TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
const TOKEN_TYPE_ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token'
const CLIENT_ASSERTION_TYPE =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
const AUTHORIZATION_DETAILS_TYPE = 'urn:tozny:agent_enrollment'
const WELL_KNOWN = '/.well-known/oauth-authorization-server'

/**
 * RFC 8414 metadata of an Identity Service realm.
 *
 * @typedef {Object} OAuthMetadata
 * @property {string} issuer
 * @property {string} token_endpoint
 * @property {string} revocation_endpoint
 * @property {string} registration_endpoint
 * @property {string} [challenge_endpoint]
 */

/**
 * The RFC 9396 authorization details of an agent enrollment. `agent_id`, `attester_id` and
 * `allowed_algs` are accepted in place of `identifier`, `attestation_policy.attester` and
 * `signing_algs`.
 *
 * @typedef {Object} EnrollmentDetails
 * @property {string} application_id
 * @property {string} [tenant_id] Keycloak Organization ID
 * @property {string} [agent_id]
 * @property {string} [identifier]
 * @property {string[]} [actions] `["create"]` (default) or `["rekey"]`
 * @property {string} [name]
 * @property {'baseline'|'high_assurance_workload'|'federated_workload'|'development_workload'} assurance_profile
 * @property {string} [attester_id]
 * @property {{attester?: string, template?: string, require?: Object[]}} [attestation_policy]
 * @property {string[]} [allowed_key_sources] `public_key` and/or `tozid_hosted`
 * @property {string[]} [allowed_algs] `ES256`, `PS256` or `EdDSA`
 * @property {string[]} [permissions] Tool permission IDs the sponsor approved
 */

/**
 * Client for the OAuth endpoints Identity Service offers for agent enrollment: RFC 8414
 * discovery, the RFC 8693 token exchange that returns an initial access token, RFC 7009
 * revocation, the ABCA challenge endpoint and RFC 7591 registration.
 *
 * Calls that authenticate an application (`exchangeSponsorToken`,
 * `revokeInitialAccessToken`) sign a `private_key_jwt` client assertion with the
 * application's private key. Make those calls from the application's backend only: the key
 * must never reach a browser or an agent. Discovery, `getChallenge` and `register` carry no
 * application secret and run wherever the agent runs.
 *
 * Failed requests reject with an AgentsApiError: `status` is the HTTP status and `code` the
 * OAuth error code. The message is the error description. Tokens are never put in a message.
 */
class AgentEnrollmentClient {
  /**
   * @param {string} apiUrl The Tozny API URL that routes to Identity Service.
   * @param {string} realmName The realm that owns the agents.
   * @param {Object} [options]
   * @param {string} [options.issuer] The realm's OAuth issuer, when it isn't
   *   `{apiUrl}/v1/identity/agents/realm/{realmName}`.
   * @param {Function} [options.fetch] A fetch implementation, instead of cross-fetch.
   * @param {number} [options.timeoutMs=10000]
   */
  constructor(apiUrl, realmName, options = {}) {
    if (!apiUrl) {
      throw new Error(
        'An API URL is required to create an agent enrollment client.'
      )
    }
    if (!realmName) {
      throw new Error(
        'A realm name is required to create an agent enrollment client.'
      )
    }
    this.issuer = (
      options.issuer ||
      `${apiUrl.replace(
        /\/+$/,
        ''
      )}/v1/identity/agents/realm/${encodeURIComponent(realmName)}`
    ).replace(/\/+$/, '')
    this._fetch = options.fetch || fetch
    this._timeoutMs = options.timeoutMs || 10000
    this._metadata = undefined
  }

  async _send(url, init) {
    const controller =
      typeof AbortController === 'function' ? new AbortController() : undefined
    const timer = controller
      ? setTimeout(() => controller.abort(), this._timeoutMs)
      : undefined
    try {
      return await this._fetch(url, {
        ...init,
        signal: controller ? controller.signal : undefined,
      })
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async _json(response) {
    const text = await response.text()
    try {
      return text ? JSON.parse(text) : undefined
    } catch (e) {
      return undefined
    }
  }

  async _fail(response) {
    const data = await this._json(response)
    const message =
      (data && (data.error_description || data.message)) ||
      response.statusText ||
      `Request failed with status ${response.status}`
    return new AgentsApiError(response, message, data && data.error)
  }

  /**
   * Reads the realm's RFC 8414 metadata: at the path-inserted well-known URL first, then
   * under the issuer. The result is cached.
   *
   * @returns {Promise<OAuthMetadata>}
   */
  async getMetadata() {
    if (this._metadata) {
      return this._metadata
    }
    const issuerUrl = new URL(this.issuer)
    const candidates = [
      `${issuerUrl.origin}${WELL_KNOWN}${issuerUrl.pathname}`,
      `${this.issuer}${WELL_KNOWN}`,
    ]
    let failure
    for (const url of candidates) {
      let response
      try {
        response = await this._send(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
      } catch (e) {
        failure = failure || e
        continue
      }
      if (!response.ok) {
        failure = failure || (await this._fail(response))
        continue
      }
      const metadata = await this._json(response)
      if (metadata && metadata.token_endpoint) {
        this._metadata = metadata
        return metadata
      }
    }
    throw failure || new Error('The realm has no OAuth metadata.')
  }

  /**
   * Signs a `private_key_jwt` client assertion (RFC 7523) with an ES256 private JWK, using
   * Web Crypto. The assertion lives for 60 seconds and has a fresh `jti`. Backend use only.
   *
   * @param {Object} options
   * @param {string} options.clientId The application ID
   * @param {Object} options.privateKey An ES256 (P-256) private JWK
   * @param {string} options.audience The issuer or the endpoint being called
   * @param {string} [options.keyId] The `kid` of the key, when the application registered several
   * @returns {Promise<string>}
   */
  static async buildClientAssertion({ clientId, privateKey, audience, keyId }) {
    const webCrypto = getWebCrypto()
    const subtle = webCrypto && webCrypto.subtle
    if (!subtle) {
      throw new Error('Web Crypto is required to sign a client assertion.')
    }
    const now = Math.floor(Date.now() / 1000)
    const header = { alg: 'ES256', typ: 'JWT' }
    if (keyId || privateKey.kid) {
      header.kid = keyId || privateKey.kid
    }
    const payload = {
      iss: clientId,
      sub: clientId,
      aud: audience,
      iat: now,
      exp: now + 60,
      jti: randomId(),
    }
    const signingInput = `${encodeSegment(
      JSON.stringify(header)
    )}.${encodeSegment(JSON.stringify(payload))}`
    const key = await subtle.importKey(
      'jwk',
      privateKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    )
    const signature = await subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      utf8Bytes(signingInput)
    )
    return `${signingInput}.${encodeSegment(new Uint8Array(signature))}`
  }

  async _clientAuth(options, audience) {
    const { clientId } = options
    if (!clientId) {
      throw new Error('clientId (the application ID) is required.')
    }
    let assertion = options.clientAssertion
    if (!assertion) {
      if (!options.privateKey) {
        throw new Error('Pass a clientAssertion or the application privateKey.')
      }
      assertion = await AgentEnrollmentClient.buildClientAssertion({
        clientId,
        privateKey: options.privateKey,
        audience,
        keyId: options.keyId,
      })
    }
    return {
      client_id: clientId,
      client_assertion_type: CLIENT_ASSERTION_TYPE,
      client_assertion: assertion,
    }
  }

  /**
   * Exchanges a sponsor's access token for a one-time initial access token (RFC 8693 with
   * RFC 9396 authorization details). The application authenticates with private_key_jwt.
   * Backend use only.
   *
   * @param {Object} options
   * @param {string} options.subjectToken The sponsor's Keycloak access token
   * @param {EnrollmentDetails} options.details What to enroll
   * @param {string} options.clientId The application ID
   * @param {Object} [options.privateKey] The application's ES256 private JWK
   * @param {string} [options.clientAssertion] A ready client assertion, instead of privateKey
   * @param {string} [options.resource] Defaults to the registration endpoint
   * @returns {Promise<{access_token: string, expires_in: number, authorization_details: Object[]}>}
   *   `access_token` is the initial access token: hand it to the agent only, and never log it.
   */
  async exchangeSponsorToken(options) {
    if (!options.subjectToken) {
      throw new Error('subjectToken (the sponsor access token) is required.')
    }
    const metadata = await this.getMetadata()
    const details = { type: AUTHORIZATION_DETAILS_TYPE, ...options.details }
    const form = new URLSearchParams({
      grant_type: GRANT_TOKEN_EXCHANGE,
      subject_token: options.subjectToken,
      subject_token_type: TOKEN_TYPE_ACCESS_TOKEN,
      requested_token_type: TOKEN_TYPE_ACCESS_TOKEN,
      resource: options.resource || metadata.registration_endpoint,
      authorization_details: JSON.stringify([details]),
      ...(await this._clientAuth(options, metadata.issuer)),
    })
    const response = await this._send(metadata.token_endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    })
    if (!response.ok) {
      throw await this._fail(response)
    }
    return this._json(response)
  }

  /**
   * Revokes an unused initial access token, for example when a hire is cancelled (RFC 7009).
   * Succeeds whether or not the token was still valid. Backend use only.
   *
   * @param {Object} options
   * @param {string} options.token The initial access token
   * @param {string} options.clientId The application ID
   * @param {Object} [options.privateKey]
   * @param {string} [options.clientAssertion]
   * @returns {Promise<void>}
   */
  async revokeInitialAccessToken(options) {
    if (!options.token) {
      throw new Error('token is required.')
    }
    const metadata = await this.getMetadata()
    const form = new URLSearchParams({
      token: options.token,
      token_type_hint: 'access_token',
      ...(await this._clientAuth(options, metadata.issuer)),
    })
    const response = await this._send(metadata.revocation_endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    })
    if (!response.ok) {
      throw await this._fail(response)
    }
  }

  /**
   * Gets a single-use attestation challenge for an agent to bind into its ABCA PoP JWT.
   *
   * @returns {Promise<string>}
   */
  async getChallenge() {
    const metadata = await this.getMetadata()
    const response = await this._send(
      metadata.challenge_endpoint || `${this.issuer}/challenge`,
      { method: 'POST', headers: { Accept: 'application/json' } }
    )
    if (!response.ok) {
      throw await this._fail(response)
    }
    const data = await this._json(response)
    return data.attestation_challenge
  }

  /**
   * Registers an agent (RFC 7591) with the initial access token. Retries once when Identity
   * Service asks for a fresh DPoP nonce or attestation challenge.
   *
   * Baseline profile: pass `dpop`, a function `(nonce) => Promise<string>` returning a DPoP
   * proof for the registration URL signed by the key being registered, including the nonce
   * when it is given. Attested profiles: pass `attestation`, a function
   * `(challenge) => Promise<{attestation: string, pop: string}>` returning the ABCA
   * attestation JWT and a PoP JWT carrying the challenge.
   *
   * @param {Object} options
   * @param {string} options.initialAccessToken
   * @param {Object} options.metadata RFC 7591 client metadata, including `jwks`
   * @param {function(string=): Promise<string>} [options.dpop]
   * @param {function(string): Promise<{attestation: string, pop: string}>} [options.attestation]
   * @returns {Promise<Object>} The client information: `client_id`, `jwks_uri` and the registered metadata
   */
  async register({ initialAccessToken, metadata, dpop, attestation }) {
    if (!initialAccessToken) {
      throw new Error('initialAccessToken is required.')
    }
    if (!dpop && !attestation) {
      throw new Error(
        'Pass dpop (baseline profile) or attestation (attested profiles) to prove possession of the key.'
      )
    }
    const server = await this.getMetadata()
    let nonce
    let challenge = attestation ? await this.getChallenge() : undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${initialAccessToken}`,
      }
      if (attestation) {
        const evidence = await attestation(challenge)
        headers['OAuth-Client-Attestation'] = evidence.attestation
        headers['OAuth-Client-Attestation-PoP'] = evidence.pop
      } else {
        headers.DPoP = await dpop(nonce)
      }
      const response = await this._send(server.registration_endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(metadata),
      })
      if (response.ok) {
        return this._json(response)
      }
      const error = await this._fail(response)
      if (attempt === 0 && error.code === 'use_dpop_nonce' && dpop) {
        nonce = response.headers && response.headers.get('DPoP-Nonce')
        if (nonce) continue
      }
      if (
        attempt === 0 &&
        error.code === 'use_attestation_challenge' &&
        attestation
      ) {
        challenge =
          (response.headers &&
            response.headers.get('OAuth-Client-Attestation-Challenge')) ||
          (await this.getChallenge())
        continue
      }
      throw error
    }
    throw new Error('Registration did not succeed.')
  }
}

function getWebCrypto() {
  if (typeof self !== 'undefined' && self.crypto) return self.crypto
  if (typeof window !== 'undefined' && window.crypto) return window.crypto
  if (typeof global !== 'undefined' && global.crypto) return global.crypto
  return undefined
}

function utf8Bytes(text) {
  const binary = unescape(encodeURIComponent(text))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function encodeSegment(value) {
  const bytes = typeof value === 'string' ? utf8Bytes(value) : value
  return base64url.stringify(bytes, { pad: false })
}

function randomId() {
  const bytes = new Uint8Array(16)
  getWebCrypto().getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

module.exports = AgentEnrollmentClient
