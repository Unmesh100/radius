import * as React from 'react'
import { GitBranch, GitCommitHorizontal, X } from 'lucide-react'

import type { ProjectGitFailure } from '../types'

interface ProjectGitCommitCheckoutModalProps {
  branchName: string
  classPrefix: string
  error: ProjectGitFailure
  isCommitting: boolean
  commitError?: string | null
  onClose: () => void
  onCommit: (message: string, options: { includeUnstaged: boolean }) => void
}

export function ProjectGitCommitCheckoutModal({
  branchName,
  classPrefix,
  error,
  isCommitting,
  commitError,
  onClose,
  onCommit,
}: ProjectGitCommitCheckoutModalProps) {
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null)
  const [message, setMessage] = React.useState('')
  const [includeUnstaged, setIncludeUnstaged] = React.useState(true)
  const changedFiles = error.changedFiles ?? []
  const changedFileCount = changedFiles.length
  const additions = changedFiles.reduce((sum, file) => sum + file.additions, 0)
  const deletions = changedFiles.reduce((sum, file) => sum + file.deletions, 0)

  React.useEffect(() => {
    inputRef.current?.focus()
  }, [])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape' && !isCommitting) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isCommitting, onClose])

  return (
    <div className={`${classPrefix}-modal-backdrop`} role="presentation">
      <div
        className={`${classPrefix}-modal ${classPrefix}-commit-modal`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${classPrefix}-commit-title`}
      >
        <div className={`${classPrefix}-commit-header`}>
          <div className={`${classPrefix}-commit-icon`} aria-hidden="true">
            <GitCommitHorizontal size={20} strokeWidth={1.9} />
          </div>
          <button
            type="button"
            className={`${classPrefix}-modal-close`}
            onClick={onClose}
            aria-label="Close"
            disabled={isCommitting}
          >
            <X size={16} strokeWidth={1.8} />
          </button>
        </div>

        <h2 id={`${classPrefix}-commit-title`} className={`${classPrefix}-commit-title`}>
          Commit your changes
        </h2>

        <div className={`${classPrefix}-commit-summary`}>
          <div className={`${classPrefix}-commit-summary-row`}>
            <span>Branch</span>
            <span className={`${classPrefix}-commit-summary-value`}>
              <GitBranch size={15} strokeWidth={1.8} />
              <span>{branchName}</span>
            </span>
          </div>
          <div className={`${classPrefix}-commit-summary-row`}>
            <span>Changes</span>
            <span className={`${classPrefix}-commit-summary-value`}>
              <span>{formatFileCount(changedFileCount)}</span>
              <span className={`${classPrefix}-commit-file-stats`}>
                <span className={`${classPrefix}-blocked-file-added`}>+{additions}</span>
                {' '}
                <span className={`${classPrefix}-blocked-file-removed`}>-{deletions}</span>
              </span>
            </span>
          </div>
        </div>

        <label className={`${classPrefix}-commit-toggle`}>
          <input
            type="checkbox"
            checked={includeUnstaged}
            onChange={(event) => setIncludeUnstaged(event.target.checked)}
            disabled={isCommitting}
          />
          <span className={`${classPrefix}-commit-toggle-track`} aria-hidden="true">
            <span className={`${classPrefix}-commit-toggle-thumb`} />
          </span>
          <span>Include unstaged</span>
        </label>

        <div className={`${classPrefix}-commit-message-header`}>
          <label className={`${classPrefix}-modal-label`} htmlFor={`${classPrefix}-commit-message`}>
            Commit message
          </label>
          <span className={`${classPrefix}-commit-instructions`}>
            Custom instructions
          </span>
        </div>
        <textarea
          id={`${classPrefix}-commit-message`}
          ref={inputRef}
          className={`${classPrefix}-modal-textarea`}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isCommitting) {
              event.preventDefault()
              onCommit(message.trim(), { includeUnstaged })
            }
          }}
          placeholder="Leave blank to autogenerate a commit message"
          disabled={isCommitting}
          spellCheck={false}
        />
        {commitError ? (
          <div className={`${classPrefix}-modal-error`}>{commitError}</div>
        ) : null}
        <div className={`${classPrefix}-modal-actions`}>
          <button
            type="button"
            className={`${classPrefix}-modal-primary`}
            disabled={isCommitting}
            onClick={() => onCommit(message.trim(), { includeUnstaged })}
          >
            {isCommitting ? 'Committing...' : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  )
}

function formatFileCount(fileCount: number): string {
  if (fileCount <= 0) return 'your changes'
  return `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`
}
