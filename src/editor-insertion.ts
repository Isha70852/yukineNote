import { type EditorState, type Text } from '@codemirror/state'

export interface EditorInsertion {
  text: Text
  length: number
}

/** Convert external text using CodeMirror's line separator rules before positioning the cursor. */
export function prepareEditorInsertion(state: EditorState, value: string): EditorInsertion {
  const text = state.toText(value)
  return { text, length: text.length }
}
