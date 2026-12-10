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

function toolServerPath(serverId) {
  return `/tool-servers/${encodeURIComponent(serverId)}`
}

function toolPermissionPath(serverId, permissionId) {
  return `${toolServerPath(serverId)}/permissions/${encodeURIComponent(
    permissionId
  )}`
}

module.exports = AgentsClient
