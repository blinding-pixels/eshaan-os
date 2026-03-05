export interface ParsedMention {
  target_entity_type: 'user' | 'record';
  target_entity_id: string;
  label: string;
}

const mentionPattern = /@\[([^\]]+)\]\(((?:user|record):[^)]+|[^)]+)\)/g;

export const extractMentionsFromText = (text: string): ParsedMention[] => {
  const source = typeof text === 'string' ? text : '';
  const found = new Map<string, ParsedMention>();
  let match = mentionPattern.exec(source);

  while (match) {
    const label = String(match[1] || '').trim();
    const rawRef = String(match[2] || '').trim();
    const typedMatch = rawRef.match(/^(user|record):(.+)$/);
    const targetEntityType = typedMatch ? typedMatch[1] : 'user';
    const targetEntityId = typedMatch ? String(typedMatch[2] || '').trim() : rawRef;

    if ((targetEntityType === 'user' || targetEntityType === 'record') && targetEntityId) {
      const key = `${targetEntityType}:${targetEntityId}`;
      found.set(key, {
        target_entity_type: targetEntityType,
        target_entity_id: targetEntityId,
        label,
      });
    }

    match = mentionPattern.exec(source);
  }

  return [...found.values()];
};

export const mentionToken = (target: { entity_type: 'user' | 'record'; entity_id: string; label: string }): string =>
  `@[${target.label}](${target.entity_type}:${target.entity_id})`;
