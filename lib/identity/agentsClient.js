const fetch = require('cross-fetch')
const { AgentsApiError } = require('../../types/errors/identity')

/**
 * @typedef {'low'|'medium'|'high'} RiskLevel
 */

/**
 * How an agent signs in.
 *
 * @typedef {Object} AgentKeySource
 * @property {'tozid_hosted'|'jwks_url'|'public_key'|'spiffe'|'federated'} type
 * @property {string} [jwks_url]
 * @property {Object[]} [keys] JWKs, for a TozID-hosted JWKS document
 * @property {string} [public_key_pem]
 * @property {string} [kid]
 * @property {string} [spiffe_id]
 * @property {string} [identity_provider]
 * @property {string} [subject]
 */

/**
 * @typedef {Object} Agent
 * @property {string} agent_id
 * @property {string} name
 * @property {string} [description]
 * @property {string} principal_id The agent's service-account user ID in Keycloak
 * @property {string} owner User ID of the person accountable for the agent
 * @property {string} [owner_username]
 * @property {'eligible'|'ineligible'} [owner_status]
 * @property {string} [created_by]
 * @property {string} [publisher]
 * @property {string} [model]
 * @property {string} [version]
 * @property {RiskLevel} risk_tier
 * @property {'provisioning'|'active'|'suspended'} status
 * @property {string} [created_at]
 * @property {AgentKeySource} [key_source]
 * @property {string} [signing_alg]
 * @property {string} [encryption_public_key]
 * @property {string[]} [roles]
 * @property {string[]} [groups]
 * @property {string[]} [permissions]
 * @property {string} [last_used_at]
 * @property {string} [registered_via] `enrollment` for agents registered through enrollment
 * @property {string} [assurance_profile]
 * @property {string} [application_id]
 * @property {string} [tenant_id]
 * @property {string} [attester_id]
 * @property {string} [attester_kind]
 * @property {Object} [attested_claims]
 * @property {string} [attested_at]
 * @property {boolean} [attester_revoked]
 */

/**
 * @typedef {Object} CreateAgentRequest
 * @property {string} agent_id
 * @property {string} name
 * @property {string} [description]
 * @property {string} owner User ID of a person eligible to own agents
 * @property {string} [publisher]
 * @property {string} [model]
 * @property {string} [version]
 * @property {RiskLevel} risk_tier
 * @property {AgentKeySource} key_source
 * @property {string} [signing_alg]
 * @property {string[]} [permissions] Tool permission IDs
 * @property {string[]} [roles]
 * @property {string[]} [groups]
 * @property {string} [encryption_public_key]
 */

/**
 * Fields of an agent that can be changed after it is created. Every field is optional.
 *
 * @typedef {Object} UpdateAgentRequest
 * @property {string} [name]
 * @property {string} [description]
 * @property {string} [owner]
 * @property {string} [publisher]
 * @property {string} [model]
 * @property {string} [version]
 * @property {RiskLevel} [risk_tier]
 * @property {string[]} [roles]
 * @property {string[]} [groups]
 * @property {string} [encryption_public_key]
 */

/**
 * @typedef {Object} AgentPermission
 * @property {string} permission_id
 * @property {string} name
 * @property {RiskLevel} risk
 * @property {string} server_id
 */

/**
 * @typedef {Object} PermissionApproval
 * @property {number} id
 * @property {string} agent_id
 * @property {string} permission_id
 * @property {'pending'|'approved'|'rejected'} status
 * @property {string} requested_by
 * @property {string} [decided_by]
 * @property {string} created_at
 * @property {string} [decided_at]
 */

/**
 * The permissions an agent holds, grouped by tool server, and those waiting for the
 * owner's approval.
 *
 * @typedef {Object} AgentPermissions
 * @property {{server_id: string, name: string, url: string, permissions: AgentPermission[]}[]} tool_servers
 * @property {PermissionApproval[]} pending_approval
 */

/**
 * @typedef {Object} AuditEvent
 * @property {number} id
 * @property {string} caller
 * @property {string} action
 * @property {string} target_type
 * @property {string} target_id
 * @property {string} result
 * @property {string} [detail]
 * @property {string} created_at
 */

/**
 * @typedef {Object} ToolPermission
 * @property {string} permission_id
 * @property {string} server_id
 * @property {string} name
 * @property {string} consent_text
 * @property {RiskLevel} risk
 * @property {string[]} roles Roles whose holders may grant the permission
 * @property {boolean} needs_review
 * @property {string[]} [agents] IDs of the agents that hold the permission
 */

/**
 * @typedef {Object} ToolServer
 * @property {string} server_id
 * @property {string} name
 * @property {string} [description]
 * @property {string} url The server's canonical URL
 * @property {number} permission_count
 * @property {number} agent_count
 * @property {ToolPermission[]} [permissions] Present in server details
 */

/**
 * The result of importing permissions from a tool server's metadata.
 *
 * @typedef {Object} ImportResult
 * @property {string} metadata_url
 * @property {ToolPermission[]} created
 * @property {{scope: string, reason: string}[]} skipped
 */

/**
 * @typedef {Object} CreateToolServerRequest
 * @property {string} server_id
 * @property {string} name
 * @property {string} [description]
 * @property {string} url
 * @property {boolean} [import] Also import permissions from the server's metadata
 */

/**
 * @typedef {Object} CreateToolPermissionRequest
 * @property {string} [permission_id]
 * @property {string} [action]
 * @property {string} name
 * @property {string} consent_text
 * @property {RiskLevel} risk
 * @property {string[]} [roles]
 */

/**
 * Fields of a tool permission that can be changed. Every field is optional.
 *
 * @typedef {Object} UpdateToolPermissionRequest
 * @property {string} [name]
 * @property {string} [consent_text]
 * @property {RiskLevel} [risk]
 * @property {string[]} [roles]
 * @property {boolean} [needs_review]
 */

/**
 * Client for the Agents and Tools APIs of the TozID Identity Service.
 *
 * Requests send a Keycloak access token as a bearer token. Identity Service accepts a
 * token issued by the realm being managed, whose subject holds `manage-agents`
 * (`view-agents` for reads) or `manage-tools` (`view-tools`), and a master realm token
 * whose subject holds the master `admin` role. The token must carry Identity Service's
 * audience.
 *
 * Failed requests reject with an AgentsApiError carrying the HTTP status and the API's
 * error code.
 */
class AgentsClient {
  /**
   * @param {string} apiUrl The Tozny API URL that routes to Identity Service, such as
   *   the realm's `apiHost` attribute.
   * @param {string} realmName The realm whose agents and tools to manage.
   * @param {string|function(): (string|undefined|Promise<string|undefined>)} token A
   *   Keycloak access token, or a function returning a current one. Pass a function when
   *   the token can expire while the client is in use.
   */
  constructor(apiUrl, realmName, token) {
    if (!apiUrl) {
      throw new Error('An API URL is required to create an agents client.')
    }
    if (!realmName) {
      throw new Error('A realm name is required to create an agents client.')
    }
    if (!token) {
      throw new Error(
        'An access token, or a function returning one, is required to create an agents client.'
      )
    }
    this.baseUrl = `${apiUrl.replace(
      /\/+$/,
      ''
    )}/v1/identity/agents/realm/${encodeURIComponent(realmName)}`
    this._getToken = typeof token === 'function' ? token : () => token
  }

  async _request(method, path, body) {
    const token = await this._getToken()
    const headers = { Accept: 'application/json' }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
    const response = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (response.status === 204) {
      return undefined
    }
    const text = await response.text()
    let data
    try {
      data = text ? JSON.parse(text) : undefined
    } catch (e) {
      data = undefined
    }
    if (!response.ok) {
      const message =
        (data && data.message) ||
        text ||
        response.statusText ||
        `Request failed with status ${response.status}`
      throw new AgentsApiError(response, message, data && data.error)
    }
    return data
  }

  // Agents

  /**
   * @param {number} [first=0] Index of the first agent to return
   * @param {number} [max=100] Most agents to return
   * @returns {Promise<Agent[]>}
   */
  async listAgents(first = 0, max = 100) {
    const result = await this._request(
      'GET',
      `/agents?first=${first}&max=${max}`
    )
    return result.agents
  }

  /**
   * @param {string} agentId
   * @returns {Promise<Agent>}
   */
  getAgent(agentId) {
    return this._request('GET', agentPath(agentId))
  }

  /**
   * Creates an agent. Its Keycloak client stays disabled until every step of creation
   * has succeeded.
   *
   * @param {CreateAgentRequest} agent
   * @returns {Promise<Agent>}
   */
  createAgent(agent) {
    return this._request('POST', '/agents', agent)
  }

  /**
   * @param {string} agentId
   * @param {UpdateAgentRequest} update
   * @returns {Promise<Agent>}
   */
  updateAgent(agentId, update) {
    return this._request('PATCH', agentPath(agentId), update)
  }

  /**
   * Deletes the agent, its Keycloak client and service-account user, and its TozID keys.
   *
   * @param {string} agentId
   * @returns {Promise<void>}
   */
  deleteAgent(agentId) {
    return this._request('DELETE', agentPath(agentId))
  }

  /**
   * Disables the agent: it can get no new tokens until resumed.
   *
   * @param {string} agentId
   * @returns {Promise<Agent>}
   */
  suspendAgent(agentId) {
    return this._request('POST', `${agentPath(agentId)}/suspend`)
  }

  /**
   * @param {string} agentId
   * @returns {Promise<Agent>}
   */
  resumeAgent(agentId) {
    return this._request('POST', `${agentPath(agentId)}/resume`)
  }

  /**
   * Sets how the agent signs in.
   *
   * @param {string} agentId
   * @param {AgentKeySource} keySource
   * @param {string} [signingAlg]
   * @returns {Promise<Agent>}
   */
  setAgentKeys(agentId, keySource, signingAlg) {
    return this._request('PUT', `${agentPath(agentId)}/keys`, {
      key_source: keySource,
      signing_alg: signingAlg,
    })
  }

  /**
   * @param {string} agentId
   * @returns {Promise<AgentPermissions>}
   */
  getAgentPermissions(agentId) {
    return this._request('GET', `${agentPath(agentId)}/permissions`)
  }

  /**
   * Replaces the agent's permissions. High-risk permissions wait for the owner's approval.
   *
   * @param {string} agentId
   * @param {string[]} permissions Tool permission IDs
   * @returns {Promise<AgentPermissions>}
   */
  setAgentPermissions(agentId, permissions) {
    return this._request('PUT', `${agentPath(agentId)}/permissions`, {
      permissions,
    })
  }

  /**
   * @param {string} agentId
   * @param {'pending'|'approved'|'rejected'} [status] Only return approvals with this status
   * @returns {Promise<PermissionApproval[]>}
   */
  async listAgentApprovals(agentId, status) {
    const query = status ? `?status=${encodeURIComponent(status)}` : ''
    const result = await this._request(
      'GET',
      `${agentPath(agentId)}/approvals${query}`
    )
    return result.approvals
  }

  /**
   * Approves or rejects a permission waiting for approval. Only the agent's owner may
   * decide.
   *
   * @param {string} agentId
   * @param {number} approvalId
   * @param {'approve'|'reject'} decision
   * @returns {Promise<PermissionApproval>}
   */
  decideApproval(agentId, approvalId, decision) {
    return this._request(
      'POST',
      `${agentPath(agentId)}/approvals/${encodeURIComponent(approvalId)}`,
      { decision }
    )
  }

  /**
   * @param {string} agentId
   * @param {number} [limit=100] Most events to return
   * @returns {Promise<AuditEvent[]>}
   */
  async listAgentEvents(agentId, limit = 100) {
    const result = await this._request(
      'GET',
      `${agentPath(agentId)}/events?limit=${limit}`
    )
    return result.events
  }

  /**
   * Adds permissions to the agent, keeping the ones it has. High-risk permissions wait for
   * the owner's approval.
   *
   * @param {string} agentId
   * @param {string[]} permissions Tool permission IDs
   * @returns {Promise<AgentPermissions>}
   */
  addAgentPermissions(agentId, permissions) {
    return this._request('POST', `${agentPath(agentId)}/permissions`, {
      permissions,
    })
  }

  /**
   * Removes one permission from the agent, or withdraws its request. It takes effect at the
   * agent's next token.
   *
   * @param {string} agentId
   * @param {string} permissionId
   * @returns {Promise<void>}
   */
  removeAgentPermission(agentId, permissionId) {
    return this._request(
      'DELETE',
      `${agentPath(agentId)}/permissions/${encodeURIComponent(permissionId)}`
    )
  }

  // Applications, attesters and enrollments (agent enrollment management)

  /**
   * @returns {Promise<Object[]>}
   */
  async listApplications() {
    const result = await this._request('GET', '/applications')
    return result.applications
  }

  /**
   * @param {string} applicationId
   * @returns {Promise<Object>}
   */
  getApplication(applicationId) {
    return this._request('GET', applicationPath(applicationId))
  }

  /**
   * Registers an application that may hire agents. Needs a realm admin.
   *
   * @param {Object} application
   * @param {string} application.application_id Its OAuth client ID at Identity Service
   * @param {string} [application.display_name]
   * @param {Object} [application.jwks] The keys it signs client assertions with, or
   * @param {string} [application.jwks_uri] where they are published
   * @param {string[]} application.allowed_profiles
   * @param {string[]} [application.allowed_attesters]
   * @param {'none'|'optional'|'required'} [application.tenant_mode]
   * @param {boolean} [application.host_agent_keys]
   * @param {string[]} [application.login_client_ids] Realm clients sponsors sign in with;
   *   Identity Service's audience is added to their tokens
   * @returns {Promise<Object>}
   */
  createApplication(application) {
    return this._request('POST', '/applications', application)
  }

  /**
   * @param {string} applicationId
   * @param {Object} update Any field of createApplication, plus `status` (`active` or `disabled`)
   * @returns {Promise<Object>}
   */
  updateApplication(applicationId, update) {
    return this._request('PATCH', applicationPath(applicationId), update)
  }

  /**
   * Disables the application and revokes its unused initial access tokens.
   *
   * @param {string} applicationId
   * @returns {Promise<void>}
   */
  disableApplication(applicationId) {
    return this._request('DELETE', applicationPath(applicationId))
  }

  /**
   * @returns {Promise<Object[]>}
   */
  async listAttesters() {
    const result = await this._request('GET', '/attesters')
    return result.attesters
  }

  /**
   * Registers an attester whose attestations Identity Service trusts. Needs a realm admin.
   *
   * @param {Object} attester
   * @param {string} attester.attester_id The `iss` of its attestation JWTs
   * @param {string} attester.kind For example `docker-host`
   * @param {Object} attester.jwks Its public signing keys
   * @param {string[]} [attester.algs]
   * @param {number} [attester.max_evidence_age_seconds]
   * @param {boolean} [attester.dev]
   * @returns {Promise<Object>}
   */
  createAttester(attester) {
    return this._request('POST', '/attesters', attester)
  }

  /**
   * Revokes an attester. Agents registered through it are flagged `attester_revoked`.
   *
   * @param {string} attesterId
   * @param {Object} [options]
   * @param {boolean} [options.suspendAgents] Also suspend those agents
   * @returns {Promise<{attester: Object, flagged_agents: string[], suspended_agents: string[]}>}
   */
  revokeAttester(attesterId, options = {}) {
    const query = options.suspendAgents ? '?suspend_agents=true' : ''
    return this._request(
      'DELETE',
      `/attesters/${encodeURIComponent(attesterId)}${query}`
    )
  }

  /**
   * Lists enrollments, newest first, for audit.
   *
   * @param {Object} [filter]
   * @param {string} [filter.state] `pending`, `registered`, `expired`, `revoked` or `failed`
   * @param {string} [filter.agentId]
   * @param {number} [filter.first=0]
   * @param {number} [filter.max=100]
   * @returns {Promise<Object[]>}
   */
  async listEnrollments(filter = {}) {
    const query = new URLSearchParams({
      first: String(filter.first || 0),
      max: String(filter.max || 100),
    })
    if (filter.state) query.set('state', filter.state)
    if (filter.agentId) query.set('agent_id', filter.agentId)
    const result = await this._request(
      'GET',
      `/agents/enrollments?${query.toString()}`
    )
    return result.enrollments
  }

  /**
   * @param {number} enrollmentId
   * @returns {Promise<Object>}
   */
  getEnrollment(enrollmentId) {
    return this._request('GET', enrollmentPath(enrollmentId))
  }

  /**
   * Revokes an unused enrollment. Needs a realm admin.
   *
   * @param {number} enrollmentId
   * @returns {Promise<void>}
   */
  revokeEnrollment(enrollmentId) {
    return this._request('DELETE', enrollmentPath(enrollmentId))
  }

  // Tool servers and permissions

  /**
   * @returns {Promise<ToolServer[]>}
   */
  async listToolServers() {
    const result = await this._request('GET', '/tool-servers')
    return result.tool_servers
  }

  /**
   * The server with its permissions and the agents that hold them.
   *
   * @param {string} serverId
   * @returns {Promise<ToolServer>}
   */
  getToolServer(serverId) {
    return this._request('GET', toolServerPath(serverId))
  }

  /**
   * @param {CreateToolServerRequest} server
   * @returns {Promise<{tool_server: ToolServer, import?: ImportResult}>}
   */
  createToolServer(server) {
    return this._request('POST', '/tool-servers', server)
  }

  /**
   * @param {string} serverId
   * @param {{name?: string, description?: string}} update
   * @returns {Promise<ToolServer>}
   */
  updateToolServer(serverId, update) {
    return this._request('PATCH', toolServerPath(serverId), update)
  }

  /**
   * Deletes the server and all its permissions, removing them from every agent.
   *
   * @param {string} serverId
   * @returns {Promise<void>}
   */
  deleteToolServer(serverId) {
    return this._request('DELETE', toolServerPath(serverId))
  }

  /**
   * Creates permissions from the scopes in the server's metadata.
   *
   * @param {string} serverId
   * @returns {Promise<ImportResult>}
   */
  importToolPermissions(serverId) {
    return this._request('POST', `${toolServerPath(serverId)}/import`)
  }

  /**
   * @param {string} serverId
   * @returns {Promise<ToolPermission[]>}
   */
  async listToolPermissions(serverId) {
    const result = await this._request(
      'GET',
      `${toolServerPath(serverId)}/permissions`
    )
    return result.permissions
  }

  /**
   * @param {string} serverId
   * @param {CreateToolPermissionRequest} permission
   * @returns {Promise<ToolPermission>}
   */
  createToolPermission(serverId, permission) {
    return this._request(
      'POST',
      `${toolServerPath(serverId)}/permissions`,
      permission
    )
  }

  /**
   * @param {string} serverId
   * @param {string} permissionId
   * @param {UpdateToolPermissionRequest} update
   * @returns {Promise<ToolPermission>}
   */
  updateToolPermission(serverId, permissionId, update) {
    return this._request(
      'PATCH',
      toolPermissionPath(serverId, permissionId),
      update
    )
  }

  /**
   * Deletes the permission, removing it from every agent.
   *
   * @param {string} serverId
   * @param {string} permissionId
   * @returns {Promise<void>}
   */
  deleteToolPermission(serverId, permissionId) {
    return this._request('DELETE', toolPermissionPath(serverId, permissionId))
  }

  /**
   * Every permission of every tool server, with the agents that hold each.
   *
   * @returns {Promise<ToolPermission[]>}
   */
  async listAllToolPermissions() {
    const servers = await this.listToolServers()
    const details = await Promise.all(
      servers.map((server) => this.getToolServer(server.server_id))
    )
    return details.reduce(
      (all, server) => all.concat(server.permissions || []),
      []
    )
  }
}

function agentPath(agentId) {
  return `/agents/${encodeURIComponent(agentId)}`
}

function applicationPath(applicationId) {
  return `/applications/${encodeURIComponent(applicationId)}`
}

function enrollmentPath(enrollmentId) {
  return `/agents/enrollments/${encodeURIComponent(enrollmentId)}`
}

function toolServerPath(serverId) {
  return `/tool-servers/${encodeURIComponent(serverId)}`
}

function toolPermissionPath(serverId, permissionId) {
  return `${toolServerPath(serverId)}/permissions/${encodeURIComponent(
    permissionId
  )}`
}

module.exports = AgentsClient
