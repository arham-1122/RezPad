export interface DerivedCheckpointHeading {
  heading: string
  bodyPreview: string
  isPlaceholder: boolean
}

/**
 * Derives a clean single-line heading from the first non-empty line of checkpoint
 * content without adding any database title column or changing SQLite schema.
 * When content is empty, falls back to a neutral label based on attached media types.
 */
export function deriveCheckpointHeading(
  content: string,
  audioCount: number,
  imageCount: number
): DerivedCheckpointHeading {
  const normalizedLines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (normalizedLines.length > 0) {
    const firstLine = normalizedLines[0]
    const remainingLines = normalizedLines.slice(1).join('\n').trim()

    return {
      heading: firstLine,
      bodyPreview: remainingLines.length > 0 ? remainingLines : firstLine.length > 76 ? firstLine : '',
      isPlaceholder: false
    }
  }

  if (audioCount > 0 && imageCount > 0) {
    return {
      heading: 'Voice note & screenshot checkpoint',
      bodyPreview: '',
      isPlaceholder: true
    }
  }
  if (audioCount > 0) {
    return {
      heading: audioCount === 1 ? 'Voice note checkpoint' : `${audioCount} voice note checkpoints`,
      bodyPreview: '',
      isPlaceholder: true
    }
  }
  if (imageCount > 0) {
    return {
      heading: imageCount === 1 ? 'Screenshot checkpoint' : `${imageCount} screenshot checkpoints`,
      bodyPreview: '',
      isPlaceholder: true
    }
  }

  return {
    heading: 'Saved checkpoint',
    bodyPreview: '',
    isPlaceholder: true
  }
}

