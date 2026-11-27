/**
 * Result of validating and sanitizing a recorded browser URL.
 */
export interface SanitizedHttpUrl {
  isSafe: boolean
  normalizedUrl: string | null
  reason: string | null
}

/**
 * Validates that a URL is strictly an HTTP or HTTPS web URL safe for external opening.
 * Rejects javascript:, file:, data:, chrome:, edge:, about:, ms-settings:, and malformed URLs.
 */
export function validateSafeHttpUrl(rawUrl: string | null | undefined): SanitizedHttpUrl {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return {
      isSafe: false,
      normalizedUrl: null,
      reason: 'No URL was recorded for this tab.'
    }
  }

  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return {
      isSafe: false,
      normalizedUrl: null,
      reason: 'No URL was recorded for this tab.'
    }
  }

  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    if (protocol !== 'http:' && protocol !== 'https:') {
      return {
        isSafe: false,
        normalizedUrl: null,
        reason: `Blocked unsupported or internal URL scheme (${parsed.protocol}). Only HTTP/HTTPS links can be opened.`
      }
    }

    if (!parsed.hostname) {
      return {
        isSafe: false,
        normalizedUrl: null,
        reason: 'Recorded URL does not contain a valid host.'
      }
    }

    return {
      isSafe: true,
      normalizedUrl: parsed.toString(),
      reason: null
    }
  } catch {
    return {
      isSafe: false,
      normalizedUrl: null,
      reason: 'Recorded URL is malformed and cannot be reopened.'
    }
  }
}

