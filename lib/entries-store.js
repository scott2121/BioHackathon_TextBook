// Persistent store for participant entries in the "creature game".
// Each entry = one participant's two answers (困難 / 解決) + the Wikispecies
// creature they chose + the AI-derived animation/movement spec for it.
// Backed by a single JSON file with atomic writes — simple and robust for a
// LAN hackathon tool. (Mirrors the design of the old CommentStore.)
import fs from 'node:fs';

export class EntryStore {
  constructor(filePath) {
    this.filePath = filePath;
    this._load();
  }

  _load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.entries = Array.isArray(data.entries) ? data.entries : [];
    } catch {
      this.entries = [];
      this._save();
    }
    this._counter = this.entries.reduce((max, e) => {
      const n = parseInt(String(e.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(max, n);
    }, 0);
  }

  _save() {
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ entries: this.entries }, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  list() {
    return this.entries;
  }

  get(id) {
    return this.entries.find((e) => e.id === id) || null;
  }

  add({ nickname, questionType, difficulty, solution, species, creature, spawn }) {
    const id = 'e' + ++this._counter;
    const now = new Date().toISOString();
    const entry = {
      id,
      nickname: (nickname && String(nickname).trim()) || '名無し',
      questionType: questionType || 'challenge',
      difficulty: String(difficulty || '').trim(),
      solution: String(solution || '').trim(),
      species: species || null, // { title, label, pageUrl, imageUrl }
      creature: creature || null, // animation/movement spec (see lib/creature.js)
      spawn: spawn || { x: Math.round(((this._counter * 0.137) % 0.8 + 0.1) * 1000) / 1000, y: 0.5 },
      createdAt: now,
    };
    this.entries.push(entry);
    this._save();
    return entry;
  }

  update(id, patch) {
    const e = this.get(id);
    if (!e) return null;
    Object.assign(e, patch);
    this._save();
    return e;
  }

  remove(id) {
    const i = this.entries.findIndex((e) => e.id === id);
    if (i < 0) return false;
    this.entries.splice(i, 1);
    this._save();
    return true;
  }
}
