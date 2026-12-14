/**
 * Default context for local Whisper transcription.
 *
 * Whisper uses this as a vocabulary/style hint. It is intentionally short so
 * it does not crowd out the actual spoken audio in the model context.
 */
export const DEFAULT_WHISPER_INITIAL_PROMPT = [
  'Retours de test en français sur un jeu vidéo et son interface.',
  'Vocabulaire courant : bug, crash, freeze, lag, FPS, UI, HUD, menu, bouton, icône, info-bulle, curseur, clic, survol,',
  'manette, clavier, raccourci, caméra, collision, hitbox, sprite, shader, animation, effet, particules, son, musique,',
  'niveau, carte, personnage, ennemi, boss, PNJ, quête, inventaire, objet, compétence, dégâts, points de vie, mana,',
  'sauvegarde, chargement, tutoriel, dialogue, cinématique, build, version, patch, Godot, playtest.',
].join(' ');

/**
 * Former defaults, replaced by the current one when a stored setting still
 * holds them unchanged (the user never edited the hint).
 */
export const LEGACY_WHISPER_INITIAL_PROMPTS: readonly string[] = [
  [
    '繁體中文的遊戲開發與軟體介面回饋。',
    '常用詞彙：icon、按鈕、UI、HUD、圖示、畫面、資訊、動態、動畫、特效、描邊、滑鼠、滑鼠移過去、點擊、地圖、角色、怪物、卡牌、牌組、藥水、藥水格、空的圖示、金幣、格擋、防住、血量、能量、攻擊、受擊、回合、結束回合、鍛造、原版、觸發點、相關資訊、相關圖片、彈出、播放完成、相同於、BUG、偵錯、打怪、打王。',
  ].join(' '),
];
