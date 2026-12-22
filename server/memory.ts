// Mémoire du joueur : un fichier Markdown commun à toutes les conversations et aux deux coaches.
// Le coach y note ce qu'il a établi sur le jeu de l'utilisateur ; l'utilisateur peut le relire et le corriger.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const SECTIONS = { faiblesse: 'Faiblesses', progres: 'Progrès', travail: 'Travaillé ensemble', autre: 'Notes' } as const;
export type Section = keyof typeof SECTIONS;

const HEAD = '# Mémoire du joueur\n\nNotes des coaches sur le jeu de bhbh, partagées entre toutes les conversations. Modifiable à la main.\n';

export class PlayerMemory {
  constructor(readonly file: string) {}

  read(): string { return existsSync(this.file) ? readFileSync(this.file, 'utf8') : ''; }

  /** Texte à joindre au prompt système (vide s'il n'y a encore rien de noté). */
  forPrompt(): string {
    const t = this.read().trim();
    if (!/^- /m.test(t)) return '';
    return `\n\n## Mémoire du joueur (notes des conversations passées, fichier ${this.file})\n\n${t.replace(/^# .*\n+/, '')}\n`;
  }

  /** Ajoute une ligne datée en fin de section (créée au besoin). */
  note(section: Section, text: string, date = new Date()): string {
    const line = `- ${text.trim().replace(/\s*\n\s*/g, ' ')} (${date.toISOString().slice(0, 10)})`;
    const title = `## ${SECTIONS[section]}`;
    const lines = (this.read() || HEAD).replace(/\s+$/, '').split('\n');
    let at = lines.indexOf(title);
    if (at < 0) { lines.push('', title, ''); at = lines.length - 2; }
    let end = at + 1;
    while (end < lines.length && !lines[end].startsWith('## ')) end++;
    while (end > at + 1 && !lines[end - 1].trim()) end--;   // avant les lignes vides de fin de section
    lines.splice(end, 0, line);
    writeFileSync(this.file, lines.join('\n') + '\n');
    return line;
  }

  /** Retire les lignes qui contiennent `fragment` ; renvoie celles retirées. */
  forget(fragment: string): string[] {
    const f = fragment.trim();
    if (f.length < 4) throw new Error('fragment trop court (4 caractères au moins)');
    const lines = this.read().split('\n');
    const gone = lines.filter((l) => l.startsWith('- ') && l.includes(f));
    if (gone.length) writeFileSync(this.file, lines.filter((l) => !gone.includes(l)).join('\n'));
    return gone;
  }
}
