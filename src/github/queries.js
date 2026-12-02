'use strict';

const VIEWER_QUERY = /* GraphQL */ `
  query Viewer { viewer { login } }
`;

const PROFILE_QUERY = /* GraphQL */ `
  query Profile($login: String!, $from: DateTime!, $to: DateTime!) {
    user(login: $login) {
      id
      login
      name
      avatarUrl
      bio
      company
      location
      websiteUrl
      twitterUsername
      url
      createdAt
      followers { totalCount }
      following { totalCount }
      publicRepos: repositories(privacy: PUBLIC, ownerAffiliations: [OWNER]) { totalCount }
      recentRepos: repositories(
        first: 100
        ownerAffiliations: [OWNER]
        orderBy: { field: CREATED_AT, direction: DESC }
      ) {
        nodes {
          name
          nameWithOwner
          url
          description
          isPrivate
          isFork
          stargazerCount
          forkCount
          createdAt
          primaryLanguage { name color }
          languages(first: 5, orderBy: { field: SIZE, direction: DESC }) { nodes { name } }
        }
      }
      topStarredRepos: repositories(
        first: 3
        ownerAffiliations: [OWNER]
        isFork: false
        orderBy: { field: STARGAZERS, direction: DESC }
      ) {
        nodes { name nameWithOwner url stargazerCount forkCount primaryLanguage { name color } }
      }
      contributionsCollection(from: $from, to: $to) {
        totalCommitContributions
        totalIssueContributions
        totalPullRequestContributions
        totalPullRequestReviewContributions
        totalRepositoryContributions
        restrictedContributionsCount
        hasAnyRestrictedContributions
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount weekday } }
        }
        pullRequestReviewContributionsByRepository(maxRepositories: 25) {
          contributions { totalCount }
          repository { nameWithOwner url }
        }
      }
    }
  }
`;

// Split from PROFILE_QUERY: GitHub resolves this part slowly, and the two run in parallel.
const REPO_CONTRIBUTIONS_QUERY = /* GraphQL */ `
  query RepoContributions($login: String!, $from: DateTime!, $to: DateTime!) {
    user(login: $login) {
      contributionsCollection(from: $from, to: $to) {
        commitContributionsByRepository(maxRepositories: 100) {
          contributions { totalCount }
          repository {
            name
            nameWithOwner
            url
            isPrivate
            stargazerCount
            owner { login }
            primaryLanguage { name color }
            languages(first: 6, orderBy: { field: SIZE, direction: DESC }) {
              totalSize
              edges { size node { name color } }
            }
          }
        }
      }
    }
  }
`;

/** Cheap query so the commit sample can start without waiting for the heavy ones. */
const TOP_REPOS_QUERY = /* GraphQL */ `
  query TopRepos($login: String!, $from: DateTime!, $to: DateTime!, $count: Int!) {
    user(login: $login) {
      id
      contributionsCollection(from: $from, to: $to) {
        commitContributionsByRepository(maxRepositories: $count) {
          contributions { totalCount }
          repository { nameWithOwner }
        }
      }
    }
  }
`;

const PR_FIELDS = /* GraphQL */ `
  ... on PullRequest {
    title
    url
    state
    merged
    createdAt
    mergedAt
    additions
    deletions
    changedFiles
    repository { nameWithOwner isPrivate owner { login } }
  }
`;

// GitHub resolves aliased searches one after another, so each search is its own request and
// they run in parallel.
const PR_SEARCH_QUERY = /* GraphQL */ `
  query PullRequestSearch($q: String!) {
    search(query: $q, type: ISSUE, first: 100) {
      issueCount
      nodes { ${PR_FIELDS} }
    }
  }
`;

const COUNT_QUERY = /* GraphQL */ `
  query SearchCount($q: String!) {
    search(query: $q, type: ISSUE, first: 1) { issueCount }
  }
`;

const ISSUE_SEARCH_QUERY = /* GraphQL */ `
  query IssueSearch($q: String!) {
    search(query: $q, type: ISSUE, first: 100) {
      issueCount
      nodes {
        ... on Issue { title url state createdAt repository { nameWithOwner } }
      }
    }
  }
`;

const STARS_QUERY = /* GraphQL */ `
  query StarsGiven($login: String!, $cursor: String) {
    user(login: $login) {
      starredRepositories(first: 100, after: $cursor, orderBy: { field: STARRED_AT, direction: DESC }) {
        pageInfo { hasNextPage endCursor }
        edges {
          starredAt
          node { nameWithOwner url stargazerCount primaryLanguage { name color } }
        }
      }
    }
  }
`;

/**
 * Commit history for a handful of repositories in one round trip. Aliases are generated
 * (r0, r1, ...) but every repository owner/name is still passed as a variable.
 */
function buildCommitSampleQuery(repoCount, perRepo) {
  const varDefs = [];
  const fields = [];
  for (let i = 0; i < repoCount; i += 1) {
    varDefs.push(`$owner${i}: String!, $name${i}: String!`);
    fields.push(`
      r${i}: repository(owner: $owner${i}, name: $name${i}) {
        nameWithOwner
        defaultBranchRef {
          target {
            ... on Commit {
              history(first: ${perRepo}, author: { id: $authorId }, since: $since, until: $until) {
                nodes { authoredDate messageHeadline committedViaWeb }
              }
            }
          }
        }
      }`);
  }
  return `query CommitSample($authorId: ID!, $since: GitTimestamp!, $until: GitTimestamp!, ${varDefs.join(', ')}) {${fields.join('')}
  }`;
}

/**
 * Reads repositories directly: the user's commits on the default branch in the window, plus the
 * repo details the stats need. Used for private (often organisation) repos that GitHub's
 * contribution graph only reports as anonymous "restricted" contributions.
 */
function buildRepoHistoryQuery(repoCount) {
  const varDefs = [];
  const fields = [];
  for (let i = 0; i < repoCount; i += 1) {
    varDefs.push(`$owner${i}: String!, $name${i}: String!`);
    fields.push(`
      r${i}: repository(owner: $owner${i}, name: $name${i}) {
        name
        nameWithOwner
        url
        isPrivate
        stargazerCount
        owner { login }
        primaryLanguage { name color }
        languages(first: 6, orderBy: { field: SIZE, direction: DESC }) {
          totalSize
          edges { size node { name color } }
        }
        defaultBranchRef {
          target {
            ... on Commit {
              history(author: { id: $authorId }, since: $since, until: $until) { totalCount }
            }
          }
        }
      }`);
  }
  return `query RepoHistory($authorId: ID!, $since: GitTimestamp!, $until: GitTimestamp!, ${varDefs.join(', ')}) {${fields.join('')}
  }`;
}

module.exports = {
  VIEWER_QUERY,
  PROFILE_QUERY,
  REPO_CONTRIBUTIONS_QUERY,
  TOP_REPOS_QUERY,
  PR_SEARCH_QUERY,
  COUNT_QUERY,
  ISSUE_SEARCH_QUERY,
  STARS_QUERY,
  buildCommitSampleQuery,
  buildRepoHistoryQuery,
};
