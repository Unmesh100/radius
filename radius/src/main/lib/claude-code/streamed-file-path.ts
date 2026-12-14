// A display hint only. Claude can spend seconds streaming the body of a Write
// after sending the path. Read complete root-level string fields once, ignoring
// nested objects and quoted JSON inside the file content. The full input is
// still parsed independently at block stop.
export class StreamedFilePath {
  private depth = 0
  private quoted = false
  private escaped = false
  private field: 'key' | 'colon' | 'value' | 'end' = 'end'
  private token = ''
  private key = ''

  push(fragment: string): Record<string, string> | undefined {
    for (const char of fragment) {
      if (this.quoted) {
        if (this.depth === 1 && (this.field === 'key' || this.key)) {
          this.token += char
        }
        if (this.escaped) this.escaped = false
        else if (char === '\\') this.escaped = true
        else if (char === '"') {
          this.quoted = false
          if (this.depth !== 1) continue
          if (this.field === 'key') {
            this.key = this.token === '"file_path"' || this.token === '"path"' ? this.token.slice(1, -1) : ''
            this.field = 'colon'
          } else if (this.field === 'value') {
            this.field = 'end'
            if (this.key) {
              try {
                const path: string = JSON.parse(this.token)
                if (path.trim()) return { [this.key]: path }
              } catch {
                // Leave malformed input to the final SDK message.
              }
            }
          }
        }
      } else if (char === '"') {
        this.quoted = true
        this.token = '"'
      } else if (char === '{' || char === '[') {
        if (this.depth === 0 && char === '{') this.field = 'key'
        this.depth++
      } else if (char === '}' || char === ']') {
        this.depth--
      } else if (this.depth === 1 && char === ',') {
        this.key = ''
        this.field = 'key'
      } else if (this.depth === 1 && this.field === 'colon' && char === ':') {
        this.field = 'value'
      }
    }
    return undefined
  }
}
