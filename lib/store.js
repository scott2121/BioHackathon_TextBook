// Persistent store for participant "raw voices" (contributions).
// Backed by a single JSON file with atomic writes — simple and robust for a
// LAN hackathon tool.
import fs from 'node:fs';

export class CommentStore {
  constructor(filePath) {
    this.filePath = filePath;
    this._load();
  }

  _load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.comments = Array.isArray(data.comments) ? data.comments : [];
    } catch {
      this.comments = [];
      this._save();
    }
    this._counter = this.comments.reduce((max, c) => {
      const n = parseInt(String(c.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(max, n);
    }, 0);
  }

  _save() {
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ comments: this.comments }, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  list() {
    return this.comments;
  }

  byChapter(slug) {
    return this.comments.filter((c) => c.chapterSlug === slug);
  }

  get(id) {
    return this.comments.find((c) => c.id === id) || null;
  }

  add({ author, chapterSlug, topicId, text }) {
    const id = 'c' + ++this._counter;
    const now = new Date().toISOString();
    const comment = {
      id,
      author: (author && String(author).trim()) || '匿名',
      chapterSlug: chapterSlug || null,
      topicId: topicId || null,
      text: String(text || '').trim(),
      status: 'raw',
      createdAt: now,
      integratedAt: null,
    };
    this.comments.push(comment);
    this._save();
    return comment;
  }

  update(id, patch) {
    const c = this.get(id);
    if (!c) return null;
    Object.assign(c, patch);
    this._save();
    return c;
  }

  remove(id) {
    const i = this.comments.findIndex((c) => c.id === id);
    if (i < 0) return false;
    this.comments.splice(i, 1);
    this._save();
    return true;
  }
}
