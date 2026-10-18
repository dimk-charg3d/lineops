const fs = require('fs');

const path = 'src/services/voiceLlmEnhancer.ts';
let content = fs.readFileSync(path, 'utf8');

// 1. Interfaces
content = content.replace(
  '  crewCount?: number | null;\n}',
  '  crewCount?: number | null;\n  teamsCount?: number | null;\n}'
);

content = content.replace(
  '  crewCount?: number | null;\n  tasks?: LlmTaskPayload[] | null;',
  '  crewCount?: number | null;\n  teamsCount?: number | null;\n  tasks?: LlmTaskPayload[] | null;'
);

// 2. System instruction
const oldPrompt = `   - crewCount: целое число требуемых специалистов (1..8), если диспетчер явно запросил нестандартный состав (например: "отправь 5 человек на 114", "усиленная бригада 4 человека"). Иначе null.`;
const newPrompt = `   - crewCount: целое число специалистов (людей, 1..12), если запрошено (например: "отправь 4 человека на 114", "бригада 3 специалиста", "5 человек", "2 команды по 2 человека" -> 4). Иначе null.
   - teamsCount: целое число команд / бригад (1..5), если запрошено (например: "отправь 2 команды на 105", "три бригады на 114"). Иначе null.`;

content = content.replace(oldPrompt, newPrompt);

content = content.replace(
  '- tasks: массив объектов [{ standId, defectId, defectName, priority, crewCount }].',
  '- tasks: массив объектов [{ standId, defectId, defectName, priority, crewCount, teamsCount }].'
);

// 3. JSON schema
const oldSchema = `  "crewCount": number | null,
  "tasks": [
    {
      "standId": string,
      "defectId": string | null,
      "defectName": string | null,
      "priority": "AOG" | "URGENT" | "ROUTINE" | null,
      "crewCount": number | null
    }
  ] | null,`;

const newSchema = `  "crewCount": number | null,
  "teamsCount": number | null,
  "tasks": [
    {
      "standId": string,
      "defectId": string | null,
      "defectName": string | null,
      "priority": "AOG" | "URGENT" | "ROUTINE" | null,
      "crewCount": number | null,
      "teamsCount": number | null
    }
  ] | null,`;

content = content.replace(oldSchema, newSchema);

// 4. Batch mapping
const oldBatch = `        const priority = t.priority || 'URGENT';
        const crewCount = typeof t.crewCount === 'number' && t.crewCount > 0 ? t.crewCount : undefined;
        return {
          standId,
          defectId,
          defectName,
          priority,
          crewCount
        };`;

const newBatch = `        const priority = t.priority || 'URGENT';
        const crewCount = typeof t.crewCount === 'number' && t.crewCount > 0 ? t.crewCount : undefined;
        const teamsCount = typeof t.teamsCount === 'number' && t.teamsCount > 0 ? t.teamsCount : undefined;
        return {
          standId,
          defectId,
          defectName,
          priority,
          crewCount,
          teamsCount
        };`;

content = content.replace(oldBatch, newBatch);

// 4b. Single task inside batch
const oldSingleBatch = `        return {
          type: 'CREATE_TASK',
          standId: single.standId,
          defectId: single.defectId,
          defectName: single.defectName,
          priority: single.priority,
          crewCount: single.crewCount,
          description: \`Голосовая команда диспетчера (AI): \${trimmed}\`,
          rawText: trimmed,
          isAiEnhanced: true
        };`;

const newSingleBatch = `        return {
          type: 'CREATE_TASK',
          standId: single.standId,
          defectId: single.defectId,
          defectName: single.defectName,
          priority: single.priority,
          crewCount: single.crewCount,
          teamsCount: single.teamsCount,
          description: \`Голосовая команда диспетчера (AI): \${trimmed}\`,
          rawText: trimmed,
          isAiEnhanced: true
        };`;

content = content.replace(oldSingleBatch, newSingleBatch);

// 5. CREATE_TASK mapping
const oldSingle = `      const priority = parsed.priority || 'URGENT';
      const crewCount = typeof parsed.crewCount === 'number' && parsed.crewCount > 0 ? parsed.crewCount : undefined;

      return {
        type: 'CREATE_TASK',
        standId,
        defectId,
        defectName,
        priority,
        crewCount,
        description: \`Голосовая команда диспетчера (AI): \${trimmed}\`,
        rawText: trimmed,
        isAiEnhanced: true
      };`;

const newSingle = `      const priority = parsed.priority || 'URGENT';
      const crewCount = typeof parsed.crewCount === 'number' && parsed.crewCount > 0 ? parsed.crewCount : undefined;
      const teamsCount = typeof parsed.teamsCount === 'number' && parsed.teamsCount > 0 ? parsed.teamsCount : undefined;

      return {
        type: 'CREATE_TASK',
        standId,
        defectId,
        defectName,
        priority,
        crewCount,
        teamsCount,
        description: \`Голосовая команда диспетчера (AI): \${trimmed}\`,
        rawText: trimmed,
        isAiEnhanced: true
      };`;

content = content.replace(oldSingle, newSingle);

fs.writeFileSync(path, content, 'utf8');
console.log('Successfully updated voiceLlmEnhancer.ts');
