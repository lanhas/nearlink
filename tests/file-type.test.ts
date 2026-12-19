import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mimeType } from '../src/main/core/files'
import { fileType, type FileType } from '../src/shared/fileType'
import { linkify } from '../src/shared/linkify'

test('classify names with Nearlink MIME metadata, including generic MIME and mixed case', () => {
  const examples: Record<FileType, string[]> = {
    document: ['周报.DOCX', '论文.pdf', '记录.md', '说明.wps', '资料.odt'],
    sheet: ['预算.XLSX', '数据.csv', 'export.ods', '账目.et'],
    slides: ['分享.PPTX', '课程.key', '会议.dps'],
    archive: ['备份.tar.gz', '附件.7Z', '图片.jpg.zip', '资料.rar'],
    audio: ['语音.M4A', '音频.mp3', '采访.wav'],
    executable: ['工具.ExE', '安装.msi', '软件.dmg', '应用.AppImage'],
    other: ['README', '未知.bin', '表格.xlsx.bak', 'data.json'],
    image: ['头像.PNG', '照片.HeIc', '图标.svg'],
    video: ['录像.MOV', '剪辑.webm', '电影.mkv']
  }
  for (const [type, names] of Object.entries(examples))
    for (const name of names) assert.equal(fileType(mimeType(name), name), type, name)
})

test('classify MIME-only attachments and recognize more specific extensions for plain text', () => {
  assert.equal(fileType('IMAGE/jpeg', '照片'), 'image')
  assert.equal(fileType('video/webm', '录像'), 'video')
  assert.equal(fileType('audio/ogg', '录音'), 'audio')
  assert.equal(fileType('application/pdf', '报告'), 'document')
  assert.equal(fileType('text/plain; charset=utf-8', '数据.CSV'), 'sheet')
  assert.equal(fileType('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '表格'), 'sheet')
  assert.equal(fileType('application/vnd.ms-powerpoint', '幻灯片'), 'slides')
  assert.equal(fileType('application/zip', '压缩包'), 'archive')
  assert.equal(fileType('application/x-msdownload', '安装包'), 'executable')
  assert.equal(fileType('application/unknown', '数据'), 'other')
})

test('shared chat link detection keeps punctuation and only recognizes HTTP(S)', () => {
  const text = '请看 https://example.org/a?q=1，或 HTTP://example.org/b. ftp://example.org/c'
  const parts = linkify(text)
  assert.deepEqual(
    parts.filter((p) => p.url).map((p) => p.url),
    ['https://example.org/a?q=1', 'HTTP://example.org/b']
  )
  assert.equal(parts.map((p) => p.text).join(''), text)
})
