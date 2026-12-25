import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentHandoff } from '../site/beautify.js';

const conversation = {
  title: 'Handoff fixture',
  source: 'https://chatgpt.com/c/example',
  exportedAt: '2026-11-25T00:00:00.000Z',
  metadata: { platform: 'chatgpt', extractionMethod: 'structured' },
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'Build a reusable city generation tool from SydForge. We decided the existing game stays the foundation. It must preserve current working systems.' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'We could create a separate editor later. The current import pipeline is implemented but not runtime verified.' }] },
    { role: 'user', content: [{ type: 'text', text: 'Please inspect the repo, update the architecture plan, and do not rewrite the game. Is the OSM dataset still available?' }] }
  ]
};

test('agent handoff leads with the latest user request', () => {
  const brief = buildAgentHandoff(conversation);
  assert.ok(brief.indexOf('## Read this first') < brief.indexOf('## Objective & original context'));
  assert.ok(brief.includes('Please inspect the repo, update the architecture plan'));
  assert.ok(brief.includes('Messages captured:** 3'));
});

test('agent handoff separates user decisions and constraints from assistant proposals', () => {
  const brief = buildAgentHandoff(conversation);
  assert.match(brief, /User decisions \(explicit wording only\)/);
  assert.match(brief, /We decided the existing game stays the foundation/);
  assert.match(brief, /User requirements & constraints/);
  assert.match(brief, /It must preserve current working systems/);
  assert.match(brief, /Assistant proposals \(not automatically approved\)/);
  assert.match(brief, /We could create a separate editor later/);
  assert.doesNotMatch(brief.split('## User decisions')[1].split('## User requirements')[0], /We could create/);
});

test('progress statements are attributed as claims and not represented as verification', () => {
  const brief = buildAgentHandoff(conversation);
  assert.match(brief, /Progress statements \(claims; verify in repository\)/);
  assert.match(brief, /implemented but not runtime verified/);
  assert.match(brief, /This handoff is not a live repository snapshot/);
  assert.match(brief, /does not establish current code state/);
});

test('string-only input remains supported without fabricating a latest request', () => {
  const brief = buildAgentHandoff('# Old handoff\n\nSome context.');
  assert.match(brief, /No user request was available/);
  assert.match(brief, /Old handoff/);
});


const skateConversation = {
  title: 'Fix Skateboard Physics',
  source: 'https://chatgpt.com/c/skate-example',
  exportedAt: '2026-11-28T18:07:07.434Z',
  metadata: { platform: 'chatgpt', extractionMethod: 'structured' },
  messages: [
    { role: 'user', content: [{ type: 'text', text: "cant seem to get air properly , shits weird." }] },
    { role: 'assistant', content: [{ type: 'text', text: 'I would focus on proper ramp launches and better airtime.' }] },
    { role: 'user', content: [{ type: 'text', text: "How else can we improve the game? The design of the park itself is quite poor, quarter pipes could be bigger, theres no half pipes. The only quarter pipe has a rail infront of it. The player looks like a cylindrical object. Would be cool if we could do double kickflips, double heelflips and varial flips. Not sure if we can even do a 180 ollie. It'd be cool if the environment had cars driving around and felt like a college campus." }] },
    { role: 'assistant', content: [{ type: 'text', text: 'We could add a bowl, a mini ramp and moving cars. This is probably my favourite idea.' }] }
  ]
};

test('handoff title follows the latest task instead of a stale conversation title', () => {
  const brief = buildAgentHandoff(skateConversation);
  assert.match(brief.split('\n')[0], /The design of the park itself is quite poor/);
  assert.match(brief, /Conversation title:\*\* Fix Skateboard Physics/);
});

test('user feature ideas are attributed to the user, never to assistant proposals', () => {
  const brief = buildAgentHandoff(skateConversation);
  const ideas = brief.split('## User feature ideas')[1].split('## Assistant proposals')[0];
  const proposals = brief.split('## Assistant proposals')[1].split('## Progress statements')[0];
  assert.match(ideas, /quarter pipes could be bigger/);
  assert.match(ideas, /double kickflips/);
  assert.match(ideas, /college campus/);
  assert.doesNotMatch(proposals, /quarter pipes could be bigger/);
  assert.match(proposals, /We could add a bowl/);
  assert.doesNotMatch(proposals, /double kickflips/);
});

test('natural-language user requests are captured without requiring imperative line starts', () => {
  const brief = buildAgentHandoff(skateConversation);
  const actions = brief.split('## User action requests')[1].split('## Relevant files')[0];
  assert.match(actions, /How else can we improve the game/);
});

test('markdown conversation transcripts retain speaker roles during handoff extraction', () => {
  const markdown = [
    '# Stale conversation title',
    '## 1. You',
    'Please redesign the skatepark and add a proper halfpipe.',
    '## 2. Assistant',
    'We could add a bowl later.',
    ''
  ].join('\n');
  const brief = buildAgentHandoff(markdown);
  assert.match(brief, /Redesign the skatepark and add a proper halfpipe/);
  assert.match(brief, /Assistant proposals/);
  assert.match(brief, /We could add a bowl later/);
  assert.doesNotMatch(brief.split('## User feature ideas')[1].split('## Assistant proposals')[0], /We could add a bowl/);
});


test('fenced code is excluded from user intent classification', () => {
  const fence = String.fromCharCode(96).repeat(3);
  const conversationWithCode = {
    title: 'Review a snippet',
    messages: [{
      role: 'user',
      content: [{
        type: 'text',
        text: [
          'Please inspect this example:',
          '',
          fence + 'js',
          '// would be cool to build a new app and add a feature',
          fence,
          '',
          'I only want a review of the existing approach.'
        ].join('\n')
      }]
    }]
  };
  const brief = buildAgentHandoff(conversationWithCode);
  const ideas = brief.split('## User feature ideas')[1].split('## Assistant proposals')[0];
  const actions = brief.split('## User action requests')[1].split('## Relevant files')[0];
  assert.match(actions, /Please inspect this example/);
  assert.doesNotMatch(ideas, /build a new app/);
  assert.doesNotMatch(actions, /build a new app/);
});


test('terminal screenshots do not replace the user task with text displayed inside the terminal', () => {
  const conversationWithTerminal = {
    title: 'Improve Terminal UX',
    source: 'https://chatgpt.com/c/terminal-example',
    exportedAt: '2026-11-29T07:41:06.197Z',
    metadata: { platform: 'chatgpt', extractionMethod: 'structured' },
    messages: [
      { role: 'user', content: [{ type: 'text', text: [
        'my terminal UX could be improved: Volley OS › Pocket Heist › Make a top down isometric Pokemon Red Blue Yellow gameboy style aesthetic Grand Theft Auto game. Paused ○ ○ ○ ○ ○ Milestone 1 of 5 · Thin slice: walk the block, reach the getaway',
        '────────────────────────────────────────────────────────────────────────────────────────',
        '│ 4-shade GameBoy green palette with original pixel art. Milestone 1 delivers a thin playable',
        '│ slice: title, walking a hero through an isometric city block, reaching a getaway marker,',
        '● Reviewer 05:07 PM',
        '│ The first milestone is a suitable thin slice, but two checks can fail with a correct implementation.',
        '● Writer 05:08 PM',
        '│ Revised plan: Volley OS will build Pocket Heist.',
      ].join('\n') }] },
      { role: 'assistant', content: [{ type: 'text', text: [
        '<box border radius="lg" gap={3}>',
        '**VOLLEY OS**',
        '<badge color="success">RUNNING</badge>',
        'I would introduce a consistent visual language.',
        "I'd improve the existing terminal around three things.",
        '<box background="surface-secondary">',
        '<badge color="warning">PAUSED</badge>',
        '</box>',
      ].join('\n') }] },
      { role: 'user', content: [{ type: 'text', text: 'https://github.com/Chimthuwu/434t34t34t354' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'The repository appears empty. Please send the source file.' }] },
      { role: 'user', content: [{ type: 'text', text: 'https://github.com/Chimthuwu/434t34t34t354/blob/main/235534354345345y.txt' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Looking at tui/views.js and tui/app.js, you have a persistent breadcrumb and a live activity feed. <badge color="success">DONE</badge>' }] }
    ]
  };
  const brief = buildAgentHandoff(conversationWithTerminal);
  const readFirst = brief.split('## Read this first')[1].split('## Objective')[0];
  const objective = brief.split('## Objective & original context')[1].split('## Conversation metadata')[0];
  const ideas = brief.split('## User feature ideas')[1].split('## Assistant proposals')[0];
  const proposals = brief.split('## Assistant proposals')[1].split('## Progress statements')[0];
  const progress = brief.split('## Progress statements')[1].split('## Open questions')[0];
  const actions = brief.split('## User action requests')[1].split('## Relevant files')[0];

  assert.match(brief.split('\n')[0], /Improve Terminal UX|My terminal UX could be improved/i);
  assert.match(readFirst, /my terminal UX could be improved/i);
  assert.match(objective, /my terminal UX could be improved/i);
  assert.doesNotMatch(objective, /Pocket Heist|GameBoy green palette|Reviewer 05:07/);
  assert.doesNotMatch(ideas, /top down isometric|Pocket Heist|GameBoy green palette/);
  assert.doesNotMatch(proposals, /my terminal UX could be improved/);
  assert.match(proposals, /I'd improve the existing terminal around three things/);
  assert.doesNotMatch(progress, /<badge|RUNNING|PAUSED|Milestone 1 of 5/);
  assert.match(actions, /my terminal UX could be improved/i);
  assert.match(brief, /434t34t34t354/);
});
