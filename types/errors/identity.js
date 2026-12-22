const { RequestError, GeneralError } = require('./general')

/**
 * Indicates that the identity is locked
 */
class IdentityLockedError extends RequestError {
  constructor(...params) {
    super(...params)

    this.name = 'IdentityLockedError'
  }
}

/**
 * Indicates the provided credentials were invalid
 */
class InvalidCredentials extends RequestError {
  constructor(...params) {
    super(...params)

    this.name = 'InvalidCredentials'
  }
}

/**
 * Surrounding requests worked, but the credential note was not fetched.
 */
class CredentialNoteError extends RequestError {
  constructor(...params) {
    super(...params)

    this.name = 'CredentialNoteError'
  }
}

/**
 * Wraps an error in decoding serialized identity data stored in a note
 */
class CredentialDataError extends GeneralError {
  constructor(...params) {
    super(...params)

    this.name = 'CredentialDataError'
  }
}

/**
 * Indicates an error in realm configuration is present
 */
class RealmConfigurationError extends GeneralError {
  constructor(...params) {
    super(...params)

    this.name = 'RealmConfigurationError'
  }
}

/**
 * Indicates the current session is expired and a new one must be established
 */
class SessionExpiredError extends GeneralError {
  constructor(...params) {
    super(...params)

    this.name = 'SessionExpiredError'
  }
}

class ClockDriftError extends RequestError {
  constructor(...params) {
    super(...params)

    this.name = 'ClockDriftError'
  }
}

class TokenExpiredError extends RequestError {
  constructor(...params) {
    super(...params)

    this.name = 'TokenExpiredError'
  }
}

/**
 * An error response from the Agents or Tools API of the Identity Service.
 *
 * `status` is the HTTP status. `code` is the API's error code, the `error` field of the
 * response body, when the service sent one.
 */
class AgentsApiError extends RequestError {
  constructor(response, message, code) {
    super(response, message)

    this.name = 'AgentsApiError'
    this.status = response.status
    this.code = code
  }
}

/**
 * An agent enrollment the SDK refused before or between requests to Identity Service: the
 * authorization details break a request body rule (`code` is `invalid_enrollment_details` and
 * `field` names the member), or IMS already has the agent and the caller does not own it
 * (`code` is `agent_conflict_unowned`, status 409, and `cause` is the IMS error).
 */
class AgentEnrollmentError extends GeneralError {
  constructor(message, { code, status, field, cause } = {}) {
    super(message)

    this.name = 'AgentEnrollmentError'
    this.code = code
    this.status = status
    this.field = field
    this.cause = cause
  }
}

module.exports = {
  IdentityLockedError,
  InvalidCredentials,
  CredentialNoteError,
  CredentialDataError,
  RealmConfigurationError,
  SessionExpiredError,
  ClockDriftError,
  TokenExpiredError,
  AgentsApiError,
  AgentEnrollmentError,
}
