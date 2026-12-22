const { base64url } = require('rfc4648')
const { AgentEnrollmentError } = require('../../types/errors/identity')

const AUTHORIZATION_DETAILS_TYPE = 'urn:tozny:agent_enrollment'
const ACTIONS = ['create', 'rekey']
const ASSURANCE_PROFILES = [
  'baseline',
  'high_assurance_workload',
  'federated_workload',
  'development_workload',
]
const KEY_SOURCES = ['public_key', 'tozid_hosted']
const SIGNING_ALGS = ['ES256', 'PS256', 'EdDSA']

function invalid(field, message) {
  return new AgentEnrollmentError(message, {
    code: 'invalid_enrollment_details',
    field,
  })
}

function optionalText(details, field) {
  const value = details[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw invalid(field, `${field} must be a string.`)
  }
  return value.trim() || undefined
}

function requiredText(details, field, message) {
  const value = optionalText(details, field)
  if (!value) throw invalid(field, message)
  return value
}

function textList(details, field, allowed) {
  const value = details[field]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) {
    throw invalid(field, `${field} must be an array of strings.`)
  }
  const out = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw invalid(field, `${field} must hold only non-empty strings.`)
    }
    const text = item.trim()
    if (allowed && !allowed.includes(text)) {
      throw invalid(
        field,
        `${field}: "${text}" is not supported; use ${allowed.join(', ')}.`
      )
    }
    if (!out.includes(text)) out.push(text)
  }
  return out
}

function sameSet(a, b) {
  return a.length === b.length && a.every((value) => b.includes(value))
}

/**
 * Checks the authorization details of an agent enrollment against the rules Identity Service
 * applies to the request body, plus the ones TozID agent enrollment adds on top, and returns a
 * clean copy: strings trimmed, lists de-duplicated, empty optional members dropped. Nothing is
 * sent, so a bad request fails here with a clear message instead of a round trip.
 *
 * - `application_id`, `tenant_id` and the agent ID (`agent_id` or `identifier`) are required.
 *   The tenant is always required: it locks the one-time token to the agent and the
 *   organization that hires it.
 * - `actions` is absent (Identity Service treats that as create), `["create"]` or `["rekey"]`.
 * - `assurance_profile` is one of baseline, high_assurance_workload, federated_workload or
 *   development_workload.
 * - Attested profiles need an attester (`attester_id` or `attestation_policy`). The baseline
 *   profile takes neither, and only it may set `jwks_uri_allowed`.
 * - `allowed_algs`/`signing_algs` are ES256, PS256 or EdDSA; `allowed_key_sources` are
 *   public_key or tozid_hosted; `permissions` are non-empty strings. An alias and the member
 *   it stands for (`agent_id`/`identifier`, `attester_id`/`attestation_policy.attester`,
 *   `allowed_algs`/`signing_algs`) must agree.
 *
 * @param {import('./agentEnrollmentClient').EnrollmentDetails} details
 * @returns {import('./agentEnrollmentClient').EnrollmentDetails}
 * @throws {AgentEnrollmentError} `code` invalid_enrollment_details, `field` the member at fault
 */
function validateEnrollmentDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    throw invalid('details', 'The enrollment details must be an object.')
  }
  const clean = { ...details }

  if (
    clean.type !== undefined &&
    clean.type !== null &&
    clean.type !== AUTHORIZATION_DETAILS_TYPE
  ) {
    throw invalid('type', `type must be ${AUTHORIZATION_DETAILS_TYPE}.`)
  }
  delete clean.type

  clean.application_id = requiredText(
    details,
    'application_id',
    'application_id is required.'
  )
  clean.tenant_id = requiredText(
    details,
    'tenant_id',
    'tenant_id (the Keycloak Organization ID of the hiring organization) is required.'
  )

  const agentId = optionalText(details, 'agent_id')
  const identifier = optionalText(details, 'identifier')
  if (agentId && identifier && agentId !== identifier) {
    throw invalid('agent_id', 'agent_id and identifier differ.')
  }
  if (!agentId && !identifier) {
    throw invalid('agent_id', 'agent_id (the agent ID) is required.')
  }
  delete clean.agent_id
  delete clean.identifier
  if (agentId) clean.agent_id = agentId
  if (identifier) clean.identifier = identifier

  const actions = textList(details, 'actions')
  delete clean.actions
  if (actions !== undefined) {
    if (actions.length !== 1 || !ACTIONS.includes(actions[0])) {
      throw invalid('actions', 'actions must be ["create"] or ["rekey"].')
    }
    clean.actions = actions
  }

  const profile = optionalText(details, 'assurance_profile')
  if (!ASSURANCE_PROFILES.includes(profile)) {
    throw invalid(
      'assurance_profile',
      `assurance_profile must be one of ${ASSURANCE_PROFILES.join(', ')}.`
    )
  }
  clean.assurance_profile = profile

  const attesterId = optionalText(details, 'attester_id')
  delete clean.attester_id
  const policy = details.attestation_policy
  if (
    policy !== undefined &&
    policy !== null &&
    (typeof policy !== 'object' || Array.isArray(policy))
  ) {
    throw invalid('attestation_policy', 'attestation_policy must be an object.')
  }
  if (profile === 'baseline') {
    if (attesterId || policy) {
      throw invalid(
        attesterId ? 'attester_id' : 'attestation_policy',
        'The baseline profile takes no attester_id or attestation_policy.'
      )
    }
  } else {
    if (!attesterId && !policy) {
      throw invalid(
        'attester_id',
        `The ${profile} profile needs an attester: pass attester_id or attestation_policy.`
      )
    }
    if (details.jwks_uri_allowed) {
      throw invalid(
        'jwks_uri_allowed',
        'jwks_uri_allowed is only for the baseline profile.'
      )
    }
    if (
      attesterId &&
      policy &&
      policy.attester &&
      String(policy.attester).trim() !== attesterId
    ) {
      throw invalid(
        'attester_id',
        'attester_id and attestation_policy.attester differ.'
      )
    }
    if (attesterId) clean.attester_id = attesterId
  }

  const allowedAlgs = textList(details, 'allowed_algs', SIGNING_ALGS)
  const signingAlgs = textList(details, 'signing_algs', SIGNING_ALGS)
  if (allowedAlgs && signingAlgs && !sameSet(allowedAlgs, signingAlgs)) {
    throw invalid('allowed_algs', 'allowed_algs and signing_algs differ.')
  }
  for (const [field, value] of [
    ['allowed_algs', allowedAlgs],
    ['signing_algs', signingAlgs],
    [
      'allowed_key_sources',
      textList(details, 'allowed_key_sources', KEY_SOURCES),
    ],
    ['permissions', textList(details, 'permissions')],
  ]) {
    if (value === undefined) delete clean[field]
    else clean[field] = value
  }

  return clean
}

/**
 * The Keycloak Organization a sponsor's access token names, when its `organization` claim
 * names exactly one organization with its ID; otherwise undefined. Use it to find the tenant
 * of a hire when the sponsor belongs to one organization only. The token's signature is not
 * checked: Identity Service checks the token when it is exchanged.
 *
 * @param {string} accessToken
 * @returns {string|undefined}
 */
function tenantIdFromSponsorToken(accessToken) {
  try {
    const segment = String(accessToken || '').split('.')[1] || ''
    const bytes = base64url.parse(segment, { loose: true })
    const claims = JSON.parse(new TextDecoder().decode(bytes))
    const organization = claims && claims.organization
    if (
      !organization ||
      typeof organization !== 'object' ||
      Array.isArray(organization)
    ) {
      return undefined
    }
    const ids = Object.values(organization)
      .map((entry) =>
        entry && typeof entry === 'object' ? entry.id : undefined
      )
      .filter((id) => typeof id === 'string' && id.length > 0)
    return ids.length === 1 ? ids[0] : undefined
  } catch (e) {
    return undefined
  }
}

/**
 * Whether Identity Service refused a `create` because it already has an agent with this ID.
 * IMS puts a stable reason first in `error_description` (`agent_conflict: agent X already
 * exists`, error `invalid_authorization_details`): this matches that reason, never the wording
 * after it.
 *
 * @param {*} error
 * @returns {boolean}
 */
function isAgentConflict(error) {
  return Boolean(
    error &&
      error.code === 'invalid_authorization_details' &&
      typeof error.message === 'string' &&
      /^agent_conflict(:|$)/.test(error.message.trim())
  )
}

module.exports = {
  AUTHORIZATION_DETAILS_TYPE,
  ACTIONS,
  ASSURANCE_PROFILES,
  KEY_SOURCES,
  SIGNING_ALGS,
  validateEnrollmentDetails,
  tenantIdFromSponsorToken,
  isAgentConflict,
}
