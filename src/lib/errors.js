'use strict';

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}

/** An error coming from GitHub, already mapped to the status we should answer with. */
class GitHubError extends HttpError {
  constructor(status, code, message, details) {
    super(status, code, message, details);
    this.name = 'GitHubError';
  }
}

module.exports = { HttpError, GitHubError };
