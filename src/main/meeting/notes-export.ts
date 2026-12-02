import { BrowserWindow, dialog } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { getMeetingNote, listMeetingNotes } from './notes'
import { formatAllMeetingNotesText } from './notes-text'

export type ExportMeetingNotesResult =
  | { canceled: true }
  | { canceled: false; path: string; count: number }

/** Save every stored meeting note as one plain-text file. */
export async function exportAllMeetingNotesTxt(
  sender?: Electron.WebContents,
  selfName = 'You'
): Promise<ExportMeetingNotesResult> {
  const notes = listMeetingNotes()
  const details = notes
    .map((note) => getMeetingNote(note.id))
    .filter((note): note is NonNullable<typeof note> => Boolean(note))

  const body = formatAllMeetingNotesText(
    details.map((note) => ({
      title: note.title,
      startedAt: note.startedAt,
      endedAt: note.endedAt,
      lines: note.lines,
      files: note.files,
      answers: note.answers,
      summary: note.summary,
      selfName
    })),
    selfName
  )

  const stamp = new Date().toISOString().slice(0, 10)
  const defaultPath = join(homedir(), `rowe-meeting-notes-${stamp}.txt`)
  const parent = sender ? BrowserWindow.fromWebContents(sender) : null
  const save = parent
    ? await dialog.showSaveDialog(parent, {
        title: 'Export meeting notes',
        defaultPath,
        filters: [{ name: 'Text', extensions: ['txt'] }]
      })
    : await dialog.showSaveDialog({
        title: 'Export meeting notes',
        defaultPath,
        filters: [{ name: 'Text', extensions: ['txt'] }]
      })

  if (save.canceled || !save.filePath) {
    return { canceled: true }
  }

  writeFileSync(save.filePath, body, 'utf8')
  return { canceled: false, path: save.filePath, count: details.length }
}
