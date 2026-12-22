import { describe, expect, it } from 'vitest';
import { addressees, lastAddressee, promptFor } from '../shared/route.js';
import type { ChatItem } from '../shared/protocol.js';

describe('addressees', () => {
  it('sans mention : le dernier interlocuteur', () => {
    expect(addressees('et ici ?', 'vibe')).toEqual(['vibe']);
  });
  it('mentions dans l\'ordre, @tous, @mistral, sans doublon', () => {
    expect(addressees('@claude, fais une review', 'vibe')).toEqual(['claude']);
    expect(addressees('tu en penses quoi @Vibe ?', 'claude')).toEqual(['vibe']);
    expect(addressees('@vibe puis @claude', 'claude')).toEqual(['vibe', 'claude']);
    expect(addressees('@tous : qui a raison ?', 'vibe')).toEqual(['claude', 'vibe']);
    expect(addressees('@mistral @vibe', 'claude')).toEqual(['vibe']);
  });
  it('ignore les adresses e-mail et les mots plus longs', () => {
    expect(addressees('écris à a@claude.fr', 'vibe')).toEqual(['vibe']);
    expect(addressees('@claudette', 'vibe')).toEqual(['vibe']);
  });
});

describe('lastAddressee', () => {
  it('historique ancien sans « to » : Claude ; sinon le dernier cité', () => {
    expect(lastAddressee([], 'vibe')).toBe('vibe');
    expect(lastAddressee([{ role: 'user', text: 'x' }], 'vibe')).toBe('claude');
    expect(lastAddressee([{ role: 'user', text: 'x', to: ['claude', 'vibe'] }, { role: 'assistant', text: 'y' }], 'claude')).toBe('vibe');
  });
});

describe('promptFor', () => {
  const h: ChatItem[] = [
    { role: 'user', text: '@claude fais une review', to: ['claude'] },
    { role: 'tool', text: 'jouer_variante depuis=36', who: 'claude' },
    { role: 'assistant', text: 'Le coup 37 est la faute.', who: 'claude' },
    { role: 'user', text: '@vibe tu en penses quoi ?', to: ['vibe'] },
  ];

  it('rien de nouveau : le message seul', () => {
    expect(promptFor(h.slice(0, 1), 0, 'claude', 'MSG', true)).toBe('MSG');
  });

  it('le nouveau venu reçoit tout ce qu\'il a manqué', () => {
    const p = promptFor(h, 3, 'vibe', 'MSG', false);
    expect(p).toContain('[the player → Claude] @claude fais une review');
    expect(p).toContain('[Claude · tool] jouer_variante depuis=36');
    expect(p).toContain('[Claude] Le coup 37 est la faute.');
    expect(p.endsWith('(Message from the player:)\nMSG')).toBe(true);
    expect(p).not.toContain('tu en penses quoi');   // le message courant n'est pas répété
  });

  it('retour à Claude : seulement ce qui s\'est dit sans lui', () => {
    const h2: ChatItem[] = [...h,
      { role: 'assistant', text: 'Je préfère G3.', who: 'vibe' },
      { role: 'user', text: '@claude il a raison ?', to: ['claude'] }];
    const p = promptFor(h2, 5, 'claude', 'MSG', true);
    expect(p).toContain('[the player → Vibe] @vibe tu en penses quoi ?');
    expect(p).toContain('[Vibe] Je préfère G3.');
    expect(p).not.toContain('fais une review');
    expect(p).not.toContain('Le coup 37');
  });

  it('sans session, un coach reçoit aussi ses propres messages', () => {
    const p = promptFor(h, 3, 'claude', 'MSG', false);
    expect(p).toContain('[Claude (you)] Le coup 37 est la faute.');
  });

  it('@tous : le second voit la réponse du premier après le message', () => {
    const h3: ChatItem[] = [
      { role: 'user', text: '@tous qui a raison ?', to: ['claude', 'vibe'] },
      { role: 'assistant', text: 'Moi.', who: 'claude' },
    ];
    const p = promptFor(h3, 0, 'vibe', 'MSG', true);
    expect(p).toBe('MSG\n(Answer already given to this message:)\n[Claude] Moi.\n(Your turn, Vibe.)');
  });

  it('consigne automatique (at = longueur de l\'historique)', () => {
    expect(promptFor(h, h.length, 'claude', 'AUTO', true)).toContain('[the player → Vibe] @vibe tu en penses quoi ?');
  });
});
