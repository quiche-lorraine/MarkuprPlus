/**
 * What the hosted feedback service knows about a session: when it was sent,
 * the note left there (by an agent or in the web interface) and the pull
 * request that fixes it.
 */

import React from 'react';
import type { RemoteSessionState } from '../../shared/feedbackService';
import { Icon } from './icons';

function formatDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Only https links are shown as links; anything else stays plain text. */
function safeHttpsUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

export function FeedbackServiceSection({ remote }: { remote: RemoteSessionState }): React.ReactElement {
  const sentAt = formatDate(remote.uploadedAt);
  const changedAt = formatDate(remote.statusUpdatedAt);
  const link = safeHttpsUrl(remote.pullRequestUrl);
  return (
    <section className="ws-section ws-remote" aria-label="Feedback service">
      <h3 className="ws-section__title"><Icon name="upload" />Feedback Service</h3>
      <p className="ws-remote__meta">
        {sentAt && <span>Sent {sentAt}</span>}
        {changedAt && <span>Status changed {changedAt}</span>}
        {remote.pendingStatus && <span className="ws-remote__pending">Status change waiting to be sent</span>}
      </p>
      {remote.statusNote && (
        <blockquote className="ws-remote__note">{remote.statusNote}</blockquote>
      )}
      {link && (
        <a className="ws-remote__link" href={link} target="_blank" rel="noreferrer">
          <Icon name="link" />
          <span>{link.replace(/^https:\/\//, '')}</span>
        </a>
      )}
    </section>
  );
}
