// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Finding a person to pay: by username (their public handle) or by an
// exact email. The profiles module keeps usernames; sessions keeps emails.
// Whoever pays never learns more than the username and the name a person
// chose to show.

export type Person = {
  accountId: string;
  username: string;
  displayName: string | null;
};

export interface PeopleDirectory {
  get(accountId: string): Promise<Person | undefined>;
  byUsername(username: string): Promise<Person | undefined>;
  /**
   * Usernames starting with `prefix` (lowercase), shortest first, at most `limit`, after skipping
   * `offset` of them: whoever filters the answer (hidden people, blocked ones) asks for the next
   * page instead of coming up short.
   */
  searchUsernames(prefix: string, limit: number, offset?: number): Promise<Person[]>;
}

/**
 * What a person lets others do to find them. The accounts module keeps the
 * setting ("find me by username"); whoever shows a person to strangers asks
 * here first.
 */
export interface FindSettings {
  /** May this profile be shown to someone who typed its username? */
  findableByUsername(accountId: string): Promise<boolean>;
}
