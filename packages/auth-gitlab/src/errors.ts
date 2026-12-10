/** GitLab answered an OAuth or API call with a non-2xx status. */
export class GitLabSignInError extends Error {
  readonly status: number
  constructor(what: string, status: number) {
    super(`GitLab ${what} failed with HTTP ${status}`)
    this.name = 'GitLabSignInError'
    this.status = status
  }
}
