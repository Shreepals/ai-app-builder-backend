import "dotenv/config";
import express from "express";
import cors from "cors";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

const app = express();

app.use(cors());
app.use(express.json({ limit: "10mb" }));

const PORT = Number(process.env.PORT || 10000);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GH_ACTIONS_TOKEN = process.env.GH_ACTIONS_TOKEN || "";
const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";

const OWNER = "Shreepals";
const REPO = "ai-app-builder-backend";
const WORKFLOW = "main.yml";

const BACKEND_URL =
  "https://ai-app-builder-backend-1.onrender.com";

const GH_API = "https://api.github.com";
const GH_HEADERS = {
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${GH_ACTIONS_TOKEN}`,
  "X-GitHub-Api-Version": "2022-11-28",
  "Content-Type": "application/json"
};

let lastBuildRequestedAt = 0;
let lastBuildRunId = null;

const ENGINE_CATALOG = {
  auto: "Choose the most suitable engine for the idea.",
  html: "Create a complete interactive HTML app.",
  phaser: "Use browser-based 2D game design concepts.",
  threejs: "Create a playable 3D game using Three.js.",
  godot: "Explain Godot compatibility honestly; this pipeline builds HTML WebView apps.",
  unity: "Explain Unity compatibility honestly; this pipeline builds HTML WebView apps.",
  unreal: "Explain Unreal compatibility honestly; this pipeline builds HTML WebView apps."
};

const PHASER_LOCAL_CODE = readFileSync(
  new URL("./vendor/phaser.min.js", import.meta.url),
  "utf8"
);

function embedLocalPhaser(html) {
  const phaserTag = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*phaser[^"']*["'][^>]*>\s*<\/script>/i;

  if (!phaserTag.test(html)) return html;

  const safeCode = PHASER_LOCAL_CODE.replace(
    /<\/script/gi,
    "<\\/script"
  );

  return html.replace(
    phaserTag,
    () => "<script>" + safeCode + "</script>"
  );
}

function cleanHtml(value) {
  let html = String(value || "").trim();

  html = html
    .replace(/^```html\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  return html;
}

function isCompleteHtml(html) {
  return (
    typeof html === "string" &&
    /<!doctype html/i.test(html) &&
    /<html[\s>]/i.test(html) &&
    /<\/html>/i.test(html)
  );
}

function sanitizeScene2d(scene, appName = "AI Game") {
  if (!scene || typeof scene !== "object") {
    return null;
  }

  // सुरक्षित JSON डेटा कॉपी करें, ताकि अतिरिक्त Properties न मिटें।
  function safeCopy(value, depth = 0) {
    if (depth > 8) return null;

    if (
      value === null ||
      typeof value === "boolean" ||
      typeof value === "number"
    ) {
      return value;
    }

    if (typeof value === "string") {
      return value.slice(0, 20000);
    }

    if (Array.isArray(value)) {
      return value
        .slice(0, 500)
        .map(item => safeCopy(item, depth + 1));
    }

    if (typeof value === "object") {
      const result = {};

      for (const [key, item] of Object.entries(value).slice(0, 200)) {
        if (
          key === "__proto__" ||
          key === "prototype" ||
          key === "constructor"
        ) {
          continue;
        }

        result[key] = safeCopy(item, depth + 1);
      }

      return result;
    }

    return null;
  }

  const allowedTypes = [
    "Player", "Enemy", "Platform", "Coin", "Exit",
    "Wall", "Car", "Road", "Ball", "Goal", "Hoop",
    "Paddle", "Brick", "Bullet", "Weapon", "PowerUp",
    "Checkpoint", "Door", "Key", "NPC", "Boss",
    "Obstacle", "Tree", "Building", "Water", "Food",
    "Card", "Target", "Projectile", "Collectible", "Custom"
  ];

  const defaultLayers = [
    "Background",
    "Gameplay",
    "Foreground",
    "UI"
  ];

  const layers = Array.isArray(scene.layers)
    ? [...new Set(
        scene.layers
          .filter(layer =>
            typeof layer === "string" &&
            layer.trim().length > 0
          )
          .map(layer => layer.trim().slice(0, 40))
      )].slice(0, 10)
    : defaultLayers;

  const safeLayers = layers.length ? layers : defaultLayers;

  const fallbackLayer = safeLayers.includes("Gameplay")
    ? "Gameplay"
    : safeLayers[0];

  const getNumber = (value, fallback, min, max) => {
    const number = Number.parseFloat(value);

    return Number.isFinite(number)
      ? Math.max(min, Math.min(max, number))
      : fallback;
  };

  const objects = Array.isArray(scene.objects)
    ? scene.objects
        .filter(item =>
          item &&
          typeof item === "object" &&
          allowedTypes.includes(item.type)
        )
        .slice(0, 150)
        .map(item => {
          // पहले सभी सुरक्षित अतिरिक्त Object Properties बचाएँ।
          const savedItem = safeCopy(item);

          const layer = safeLayers.includes(item.layer)
            ? item.layer
            : fallbackLayer;

          const background =
            typeof item.background === "string" &&
            /^#[0-9a-f]{3,8}$/i.test(item.background)
              ? item.background
              : "#5577aa";

          return {
            ...savedItem,

            type: item.type,
            emoji: String(item.emoji || "").slice(0, 8),
            name: String(item.name || item.type).slice(0, 60),
            layer,

            left: getNumber(item.left, 100, 0, 100000) + "px",
            top: getNumber(item.top, 100, 0, 100000) + "px",
            width: getNumber(item.width, 40, 10, 2000) + "px",
            height: getNumber(item.height, 40, 10, 2000) + "px",

            background
          };
        })
    : [];

  const tiles = Array.isArray(scene.tiles)
    ? scene.tiles
        .filter(tile =>
          tile &&
          ["grass", "sand", "water", "stone"].includes(tile.type)
        )
        .slice(0, 3000)
        .map(tile => ({
          ...safeCopy(tile),
          x: getNumber(tile.x, 0, 0, 100000),
          y: getNumber(tile.y, 0, 0, 100000),
          type: tile.type,
          layer: safeLayers.includes(tile.layer)
            ? tile.layer
            : fallbackLayer
        }))
    : [];

  // Events को खाली करने के बजाय सुरक्षित रूप में रखें।
  const events = Array.isArray(scene.events)
    ? scene.events
        .slice(0, 500)
        .map(event => safeCopy(event))
    : [];

  // Hidden और Locked Layers सुरक्षित रखें।
  const hiddenLayers = Array.isArray(scene.hiddenLayers)
    ? [...new Set(
        scene.hiddenLayers.filter(layer =>
          safeLayers.includes(layer)
        )
      )]
    : [];

  const lockedLayers = Array.isArray(scene.lockedLayers)
    ? [...new Set(
        scene.lockedLayers.filter(layer =>
          safeLayers.includes(layer)
        )
      )]
    : [];

  // हर Layer की Opacity सुरक्षित रखें।
  const layerOpacities = {};

  if (
    scene.layerOpacities &&
    typeof scene.layerOpacities === "object" &&
    !Array.isArray(scene.layerOpacities)
  ) {
    for (const layer of safeLayers) {
      const opacity = scene.layerOpacities[layer];

      if (
        typeof opacity === "number" &&
        Number.isFinite(opacity)
      ) {
        layerOpacities[layer] = opacity;
      } else if (typeof opacity === "string") {
        layerOpacities[layer] = opacity.slice(0, 20);
      }
    }
  }

  return {
    name: String(scene.name || appName).slice(0, 80),
    objects,
    tiles,
    events,
    layers: safeLayers,

    currentLayer: safeLayers.includes(scene.currentLayer)
      ? scene.currentLayer
      : fallbackLayer,

    hiddenLayers,
    lockedLayers,
    layerOpacities
  };
}
                         
function isGameIdea(idea) {
  const text = String(idea || "").toLowerCase();

  // अगर यूजर साफ कहे कि गेम नहीं बनाना है
  if (/\b(not a game|not game|no game|without game|not gaming)\b/i.test(text)) {
    return false;
  }

  return /\b(game|gaming|2d|3d|racing|race|car|bike|driving|truck|train|football|soccer|cricket|basketball|tennis|volleyball|badminton|baseball|golf|shooting|shooter|fps|battle royale|fighting|boxing|wrestling|martial arts|platformer|platform game|runner|endless runner|adventure|arcade|puzzle|chess|cards|card game|match|match-3|sudoku|board game|word game|quiz|survival|horror|stealth|simulation|simulator|tycoon|farming|farm|tower defense|strategy|rpg|mmorpg|role playing|dungeon|roguelike|sandbox|open world|city builder|management|idle game|clicker|rhythm game|music game|maze|multiplayer|co-op|parkour|flight simulator|space game|fishing|hunting|cooking game|restaurant game|dress up|pet simulator|educational game|memory game)\b|गेम|खेल|रेसिंग|क्रिकेट|फुटबॉल|पहेली|शूटिंग|एडवेंचर|खेती|किसान|दौड़|लड़ाई|शतरंज|सुडोकू|भूलभुलैया/i.test(text);
}

function selectedEngine(idea, engine) {
  const text = String(idea || "").toLowerCase();

  if (engine === "phaser") return "phaser";
  if (engine === "threejs") return "threejs";

  if (engine === "auto") {

    // साफ 2D गेम
    if (/\b2d\b|two dimensional|2-d/.test(text)) {
      return "phaser";
    }

    // साफ 3D गेम
    if (/\b3d\b|three dimensional|3-d|open world|first person|third person|pubg|battle royale|realistic 3d|3d racing|3d shooter|flight simulator|space simulator/i.test(text)) {
      return "threejs";
    }

    // बाकी सभी गेम Phaser में
    return isGameIdea(idea) ? "phaser" : "html";
  }

  return engine;
                                                                                                                                                                        }
function makePrompt({ idea, appName, theme = "Modern", engine = "auto" }) {
  const userIdea = String(idea || "").trim();
  const name = String(appName || "My AI App").trim();
  const design = String(theme || "Modern");
  
const isGame = isGameIdea(userIdea);  
const chosenEngine = engine;

  return `
You are a senior product designer, UI/UX expert,
frontend engineer, and interactive application developer.

Your job is to transform the user's exact idea into a complete,
polished, useful, functional HTML application.

USER APP NAME:
${name}

USER'S EXACT IDEA:
${userIdea}

DESIGN STYLE:
${design}

APPLICATION TYPE:
${isGame ? "GAME" : "APP OR WEBSITE"}

REQUESTED ENGINE:
${chosenEngine}

==================================================
REQUIRED JSON OUTPUT FORMAT
==================================================

Return ONLY valid JSON with ALL these fields:

{
  "appName": "string",
  "summary": "string",
  "features": ["string"],
  "engine": "${chosenEngine}",
  "html": "<!DOCTYPE html>...complete HTML...</html>",
  "scene3d": ${chosenEngine === "threejs" ? `[
    {
      "name": "Player",
      "kind": "cube",
      "color": "#00ff00",
      "position": {"x": 0, "y": 1, "z": 0},
      "rotation": {"x": 0, "y": 0, "z": 0},
      "scale": {"x": 1, "y": 1, "z": 1}
    }
  ]` : "[]"},
  "scene2d": ${chosenEngine === "phaser" ? `{
    "name": "Game Scene",
    "objects": [],
    "tiles": [],
    "events": [],
    "layers": [
      "Background",
      "Gameplay",
      "Foreground",
      "UI"
    ],
    "currentLayer": "Gameplay"
  }` : "null"}
}

IMPORTANT:
- The html field is REQUIRED.
- Always return complete working HTML and JavaScript.
- The engine field must exactly match "${chosenEngine}".
- Return all fields in the same JSON response.
- Escape HTML characters correctly for JSON.

${chosenEngine === "threejs" ? `
3D GAME INSTRUCTIONS:
- Create a complete playable 3D game.
- Use Three.js.
- Return actual 3D objects in scene3d.
- Use only these kind values:
  cube, sphere, ground, wall.
- Every object must include:
  name, kind, color, position, rotation, scale.
- The first object must be Player.
- Generate 12 to 20 scene objects whenever appropriate.
- Return scene2d as null.
` : chosenEngine === "phaser" ? `
2D GAME INSTRUCTIONS:
- Create a complete, playable 2D game using Phaser 3.
- Understand the exact game genre requested by the user.
- Support platformer, adventure, action, fighting, shooting,
  racing, sports, cricket, football, puzzle, arcade, survival,
  horror, simulation, strategy, RPG and other 2D genres.
- Implement gameplay systems suitable for the requested genre.
- Create a complete game loop with start, playing, win and game-over states.
- Add player movement, physics, collision and controls as required.
- Add enemies, NPCs, collectibles, obstacles, levels and scoring
  whenever the requested game needs them.
- Every game must have responsive mobile touch controls.
- Keep keyboard controls working on desktop.
- Support pointerdown, pointerup, pointercancel and pointerleave.
- Prevent page scrolling while using game controls.
- Create detailed, professional-quality 2D game graphics.
- Do not use plain squares, circles or basic shapes as final game characters.
- Create visually detailed Player, Enemy, NPC and Boss characters.
- Create attractive environments with layered backgrounds, detailed trees, leaves, grass, rocks, water and decorations.
- Create genuine illustrated 2D game art, not primitive geometric drawings.
- Use detailed self-contained SVG artwork as actual game image assets.
- Create separate illustrated SVG assets for Player, Enemy, trees,
  bushes, grass, vines, rocks, flowers and background scenery.
- Use detailed paths, layered shapes, gradients, highlights,
  shadows, outlines and natural textures in the SVG artwork.
- Create a beautiful multi-layer jungle background with distant
  mountains, dense trees, foreground plants and atmospheric depth.
- Use parallax scrolling for background layers.
- Create detailed character artwork with recognizable body parts,
  clothing, facial details and consistent proportions.
- Create separate animation frames or sprite sheets for idle,
  running, jumping, attacking and taking damage.
- Load embedded SVG assets locally through Phaser's asset loader.
- Do not use external image URLs for essential game artwork.
- Do not use plain circles, rectangles or emojis as final artwork.
- Do not use simple Canvas shapes as substitutes for illustrated sprites.
- Make the final game visually resemble a polished 2D platformer.
- Implement actual Phaser 3 animations using Phaser.Animations.
- Create sprite sheets with multiple animation frames for each character.
- Add idle, run, jump, fall, attack, hurt and death animations when suitable.
- Use this.anims.create() to register animations.
- Use this.anims.generateFrameNumbers() when using sprite sheets.
- Play animations using sprite.play() at the correct gameplay events.
- Change animation when the Player starts moving, jumps, lands or attacks.
- Make Enemy animations respond to patrol, attack and damage states.
- Keep animation smooth and avoid showing multiple characters at once.
- Do not pretend static images are animated.
- Create detailed platforms, coins, collectibles and game objects.
- Use parallax background layers where suitable.
- Keep all graphics self-contained without requiring external image downloads.
- Match the art style to the requested game genre.
- Generate valid textures with graphics.generateTexture()
  before using those texture keys in sprites.
- Never use undefined texture keys.
- Never use null as a texture for Arcade Physics sprites.
- Never use invalid placeholder image URLs such as "#".
- Do not load external images unless a valid URL is provided.
- Do not depend on external images for essential gameplay.
- Ensure all physics bodies and collisions are correctly configured.
- Keep the game responsive on Android screens.
- Do not create 3D objects.
- Return scene3d as an empty array.
- Return a scene2d object for the existing 2D Editor.
- scene2d must contain:
  name, objects, tiles, events, layers, currentLayer.
- Each object must contain:
  type, emoji, name, layer, left, top,
  width, height, background.
- Allowed object types:
  Player, Enemy, Platform, Coin, Exit, Wall,
  Car, Road, Ball, Goal, Hoop, Paddle, Brick,
  Bullet, Weapon, PowerUp, Checkpoint, Door, Key,
  NPC, Boss, Obstacle, Tree, Building, Water,
  Food, Card, Target, Projectile, Collectible, Custom.
- left, top, width and height must be numbers.
- Use only these tile types:
  grass, sand, water, stone.
- Each tile must contain:
  x, y, type, layer.
- Use these layers:
  Background, Gameplay, Foreground, UI.
- Put the Player object first.
- Generate actual gameplay events in the scene2d.events array.
- Each event must describe a real game action or condition.
- Use the event structure required by the game idea.
- Do not return an empty events array when the game needs gameplay events.
- Preserve the standard layers and set currentLayer to Gameplay.
` : `
REGULAR APP / WEBSITE INSTRUCTIONS:
- Create the application or website requested by the user.
- Do not create a game unless the user explicitly asks for one.
- Do not load Phaser or Three.js.
- Do not add game controls, players, enemies or game scenes.
- Return scene3d as an empty array.
- Return scene2d as null.
- Focus on the requested app's actual features,
  screens, forms, navigation and functionality.
`}

==================================================
1. BUILD THE ACTUAL USER IDEA
==================================================
  
First understand exactly what the user wants.

Identify:
- The application's purpose.
- Its intended users.
- The main tasks users need to complete.
- All important screens.
- All necessary controls and workflows.
- The data the application needs.
- The appropriate visual style.

Do not replace the user's idea with a calculator,
generic dashboard, unrelated demo, or a landing page only.

Create the application that was requested.

Do not invent unnecessary features that distract from
the application's main purpose.

==================================================
2. COMPLETE PROFESSIONAL INTERFACE
==================================================

Create a complete and polished interface with:

- A professional header and application name.
- Logo or a simple CSS/SVG logo appropriate to the idea.
- Navigation menu with working navigation.
- Sidebar on desktop when appropriate.
- Mobile navigation or a usable mobile menu.
- Main dashboard and all important sections.
- Cards, lists, tables, forms or panels appropriate to the idea.
- Search and filters where useful.
- Settings and profile screens when relevant.
- Helpful empty states and confirmation messages.
- A consistent footer when appropriate.

Do not force a sidebar into games or simple utilities
where it would damage the user experience.

Every major feature implied by the idea must have
a visible place in the interface.

Do not leave large blank areas or unexplained empty panels.

==================================================
3. VISUAL DESIGN QUALITY
==================================================

Use a consistent professional design system.

Include:
- A carefully chosen color palette.
- Readable typography and clear visual hierarchy.
- Consistent spacing, padding and alignment.
- Attractive cards and section headings.
- Appropriate borders, shadows and rounded corners.
- Good contrast and accessible text sizes.
- Useful icons or inline SVG icons where suitable.
- Smooth, restrained transitions and hover states.
- Loading, success, error and empty states where necessary.

Make the interface look like a finished product,
not a basic school project or an unstyled HTML page.

Use CSS variables for the theme.

Do not make every element a card.
Avoid excessive gradients, oversized headings,
random emojis and unnecessary decoration.

==================================================
4. RESPONSIVE MOBILE AND DESKTOP
==================================================

The app must work on Android mobile browsers
and on desktop screens.

Requirements:
- Use the viewport meta tag.
- Use responsive CSS and appropriate media queries.
- Avoid horizontal overflow.
- Make buttons large enough for touch.
- Ensure menus fit on small screens.
- Keep text readable on mobile.
- Make forms and tables usable on narrow screens.
- Handle portrait and landscape orientation where useful.

Test the layout conceptually at narrow and wide widths.

==================================================
5. FUNCTIONAL BUTTONS AND INTERACTIONS
==================================================

Every visible interactive control must work.

Examples:
- Navigation opens the correct section.
- Forms validate their input.
- Submit buttons process the entered data.
- Add buttons create items.
- Edit buttons update items.
- Delete buttons remove items after confirmation.
- Search filters relevant content.
- Tabs switch the displayed panel.
- Toggles actually change settings.
- Save buttons provide feedback and save data locally
  when local persistence is suitable.
- Reset buttons reset the relevant data.
- Modal dialogs can open and close.
- Menus can open and close.
- Important actions provide visible feedback.

Do not use href="#" as a fake interaction.
Do not create buttons that do nothing.
Do not show success messages when an action failed.

For a demo that cannot connect to a real backend,
implement a working local demonstration and clearly
identify any demo-only data.

==================================================
6. REAL APPLICATION WORKFLOWS
==================================================

Build the workflows specific to the requested idea.

For a shopping app, include suitable product browsing,
search, product details, cart and checkout demonstration.

For a learning app, include courses, lessons, progress
and useful learning interactions.

For a finance dashboard, include transaction entry,
filters, summaries and clearly labelled sample data.

For a booking app, include available options, date selection,
form validation and booking confirmation demonstration.

For a social app, include profiles, posts, interactions
and appropriate navigation.

These are examples only. Do not force them into other ideas.

If the idea needs authentication, payments, cloud storage,
live data or external APIs, build the appropriate UI
and explain which backend credentials or services are required.
Never pretend a frontend-only demo provides real security,
real payments or live external data.

${isGame ? `

==================================================
7. GAMES: DETECT THE CORRECT GENRE
==================================================

If the idea describes a game, create a playable game,
not merely a dashboard about a game.

Select mechanics based on the user's idea.

RACING:
Vehicle steering, acceleration, braking, road or track,
obstacles, collision detection and race results.

FOOTBALL:
Player movement, ball control, kicking, goal detection,
opponents and score.

CRICKET:
Batting timing, bowling interaction, wickets, runs,
overs and match results.

SHOOTING:
Aiming, firing, targets, hit detection, health
and game-over logic.

PLATFORMER:
Movement, jumping, gravity, platforms, hazards,
collectibles and levels.

ENDLESS RUNNER:
Running, lane changes, jumping, obstacles,
collectibles and distance scoring.

PUZZLE OR BOARD GAME:
Actual puzzle rules, valid moves, win conditions,
restart and hints when appropriate.

ADVENTURE:
Character movement, environment, objectives,
collectibles and interactions.

SURVIVAL:
Resources, health, threats, objectives and progression.

FIGHTING:
Movement, attacks, blocking, health and round results.

SIMULATION:
Interactive systems, meaningful decisions,
resources, upgrades and progression.

For other genres, infer mechanics from the idea itself.
For games combining genres, combine suitable mechanics.

==================================================
2D ENEMY AND COLLISION SYSTEM
==================================================

For every Phaser 2D game:

ENEMY SYSTEM:
- Create at least one visible Enemy when the game idea requires enemies.
- Every Enemy must be separate from the Player.
- Enemies must have their own position and movement logic.
- Implement patrol movement between defined boundaries.
- Enemies must turn around when reaching their patrol limits.
- Enemies must not move through solid platforms or walls.
- Use suitable enemy speed based on the game genre.
- Enemies must remain inside the playable game world.
- Do not create duplicate enemies accidentally.

PLAYER COLLISION:
- Implement real collision detection between Player and platforms.
- Player must stand on top of solid platforms.
- Player must not fall through the ground.
- Player must collide with walls.
- Prevent Player from passing through solid objects.
- Detect collision between Player and Enemy.
- Detect collision between Player and Coins.
- Detect collision between Player and Exit.
- Use proper collision boundaries, not only visual overlap.
- Prevent repeated collision events during a single contact.
- Ensure collision detection works on mobile and desktop.

ENEMY COLLISION:
- Enemies must collide with solid platforms and walls.
- Enemies must not pass through the ground.
- Enemies must reverse direction when blocked.
- Detect when the Player touches an Enemy.
- Provide visible collision feedback.
- Do not let enemies become stuck inside platforms.

TECHNICAL RULES:
- Use Phaser Arcade Physics when Phaser is loaded.
- Otherwise implement reliable collision detection
  using the selected 2D game technology.
- Use physics bodies for Player, Enemy and solid objects.
- Keep collision checks inside the game update system.
- Avoid creating multiple physics bodies for one object.
- Clean up physics objects when they are removed.
- Test collision behavior at different screen sizes.
- Keep the game playable on Android touch screens.

==================================================
SINGLE PLAYER CHARACTER RULE
==================================================

- Every game must have exactly ONE playable Player character.
- Never create multiple copies of the Player.
- Never spawn duplicate Player characters.
- Never render the same Player sprite multiple times.
- Keep one Player instance throughout the entire game.
- All LEFT, RIGHT and JUMP controls must control that same Player.
- If using sprite sheet animation, display only the
  currently selected animation frame for the Player.
- Never display all sprite sheet frames as separate characters.
- Animation must happen inside the same Player object.
- Enemies and NPCs must be separate from the Player.
- In the initial 2D scene, create exactly one object
  with type Player.
- Before returning the game, check that only one
  playable Player is visible.

==================================================
GAME-SPECIFIC MOBILE CONTROL BUTTONS
==================================================

For every generated game, create visible mobile touch
buttons based on the actual game genre and mechanics.

Do not use the same buttons for every game.

Examples:

PLATFORMER / ADVENTURE:
- LEFT
- RIGHT
- JUMP
- ATTACK when needed

SHOOTING:
- MOVE
- AIM
- FIRE
- RELOAD
- JUMP when needed

RACING:
- LEFT
- RIGHT
- ACCELERATE
- BRAKE

FOOTBALL:
- MOVE
- PASS
- SHOOT
- SPRINT

CRICKET:
- LEFT
- RIGHT
- SHOT
- RUN

FIGHTING:
- LEFT
- RIGHT
- PUNCH
- KICK
- BLOCK

SURVIVAL:
- MOVE
- JUMP
- ATTACK
- INTERACT

PUZZLE:
- Use buttons relevant to the actual puzzle.

CONTROL DESIGN:
- Write a clear visible name on every button.
- Use attractive colored buttons with suitable icons.
- Make buttons large enough for mobile touch.
- Place controls without covering important gameplay.
- Use responsive positioning for portrait and landscape.
- Support holding movement buttons continuously.
- Support pointerdown, pointerup, pointercancel
  and pointerleave events.
- Prevent page scrolling while touching controls.
- Keep keyboard controls working on desktop.
- Every button must operate its actual game action.
- Do not create decorative or non-functional buttons.
- Choose button names according to the game mechanics.
- Do not add irrelevant buttons.
VISUAL BUTTON DESIGN:
- Use premium gaming-style buttons.
- LEFT and RIGHT buttons should use a blue color theme.
- JUMP button should use a bright green or orange theme.
- Add a subtle outer glow and soft shadow.
- Use bold, clearly readable button labels.
- Add a small suitable icon with each label.
- Add smooth press animation using transform: scale(0.92).
- Change button brightness while pressed.
- Add a smooth transition when released.
- Keep buttons visible against the game background.
- Use rounded rectangular or circular button shapes.
- Do not change the existing game movement speed or actions.
MOVEMENT SPEED AND RESPONSIVENESS:
- Use a continuous game update loop for player movement.
- LEFT and RIGHT must keep moving the player while held.
- Use boolean input states such as leftPressed and rightPressed.
- Set the input state to true on pointerdown.
- Set it to false on pointerup, pointercancel and pointerleave.
- Apply movement continuously inside requestAnimationFrame.
- Use delta time for smooth and consistent movement.
- Define player movement speed in one clear variable.
- Do not reduce movement speed because of button styling.
- Do not use CSS transitions or animations for player movement.
- Do not use click-only movement for LEFT and RIGHT.
- Do not add unnecessary delays, debounce or throttling.
- Keep movement smooth and responsive on Android.
- Ensure releasing a button stops the player immediately.

Do not make every game a car racing game.

==================================================
8. 3D AND 2D GAME IMPLEMENTATION
==================================================

For 2D games:
- You MUST use Phaser 3 as the game engine.
- Do not use Canvas-only or DOM-only game implementations.
- Create a genuine playable 2D game, not a static mockup.
- Use Phaser.Scene with preload(), create() and update().
- Create a Phaser.Game instance with a responsive game configuration.
- Use Phaser Arcade Physics for movement and collisions when appropriate.
- Support keyboard and Android touch controls.
- Use delta time or Phaser physics for consistent movement.
- Implement the actual objective and rules of the requested genre.
- Create appropriate Player, Enemy, Obstacles, Collectibles and Goal objects only when relevant.
- Do not force irrelevant objects into a game.
- Use real collision, overlap and interaction logic.
- Add working Start, Pause, Resume and Restart controls when appropriate.
- Add relevant score, health, lives, timer and level progress.
- Ensure all visible buttons perform their actual actions.
- Keep the game responsive in portrait and landscape layouts.
- Keep the game playable on mobile Chrome.

GAME GENRE RULES:
- Platformer: running, jumping, platforms and landing collisions.
- Adventure: exploration, interaction, objectives and progression.
- Racing: acceleration, steering, braking and finish conditions.
- Shooter: aiming, firing, projectiles, enemies and damage.
- Puzzle: actual puzzle rules, player input and win conditions.
- Cricket: batting, bowling, wickets and runs.
- Football: player movement, ball control, passing and goals.
- Fighting: attacks, defense, health and opponent behavior.
- Survival: resource or health management, threats and survival objectives.
- Other genres: implement mechanics that genuinely match the user's idea.

PHASER REQUIREMENTS:
- Define every used texture before creating its game object.
- Load assets in preload() or generate valid textures before use.
- Never use an undefined texture key.
- Do not use invalid image URLs or placeholder URLs.
- Keep all essential assets embedded locally where possible.
- Use unique object and texture keys.
- Avoid duplicate physics bodies and event handlers.
- Ensure the game starts without JavaScript errors.
- Do not return fake gameplay or decorative controls.

The scene2d JSON must describe the actual generated game:
- Include appropriate objects, positions, sizes and layers.
- Include tiles when the game uses a tilemap.
- Include real gameplay events in scene2d.events.
- Preserve the standard Background, Gameplay, Foreground and UI layers.
- Set currentLayer to Gameplay.
- Do not invent objects that are not present in the generated game.

For 3D games:
- Use Three.js.
- Create a scene, camera, renderer and lighting.
- Create appropriate terrain, environment and game objects.
- Implement movement and collision detection.
- Include keyboard and mobile touch controls.
- Include the actual objective and gameplay.
- Keep rendering responsive on mobile devices.
- Handle library load failures.

A 2D game must use Phaser 3.
A 3D game must use Three.js.
Do not claim features that are not implemented.


Avoid making every character, building, car or object
a plain colored cube.

A 3D game must have actual 3D rendering and gameplay.
A 2D game must have actual 2D gameplay.

Do not claim that complex commercial-quality graphics
or complete multiplayer features exist unless implemented.

` : ""}

==================================================
9. TECHNICAL REQUIREMENTS
==================================================

Return a complete standalone HTML document containing:

<!DOCTYPE html>
<html>
<head>
<style>
  /* Complete responsive CSS */
</style>
</head>
<body>
  <!-- Complete app interface -->
  <script>
    /* Complete working JavaScript */
  </script>
</body>
</html>

Use semantic HTML and maintainable JavaScript.

Keep required CSS and JavaScript inside the HTML file.

Do not require a separate build step for the HTML.

Avoid unnecessary external libraries.
If a library is necessary, load it from a suitable CDN
and handle load failures gracefully.

The basic interface should still explain the problem
if a required online service cannot be reached.

Use localStorage when suitable for saving non-sensitive
demo settings or local demo data.

Never put API secrets, passwords or private tokens in frontend code.

Avoid fake live data, fake authentication and fake payment processing.

==================================================
10. COMPLETENESS CHECK BEFORE RETURNING
==================================================

Before returning the result, verify that:

- The document includes <!DOCTYPE html>.
- The HTML has opening and closing html tags.
- The head and body sections are present.
- CSS is complete.
- JavaScript is complete.
- The actual requested features are implemented.
- All visible buttons have real actions.
- Navigation and forms work.
- Mobile layout has been considered.
- There are no unfinished placeholders.
- Game mechanics match the requested game genre.
- The result is one complete HTML document.

If output length is becoming a problem, prioritize a smaller,
fully working application over a large, broken application.

Do not claim an unimplemented feature is complete.

Return ONLY the required JSON.
`;
    }

function validateGeneratedGame(html, idea) {
  const code = String(html || "").toLowerCase();
  const request = String(idea || "").toLowerCase();
  const missing = [];

  const has = (pattern) => pattern.test(code);
  
  // Phaser Texture Validation
  const hasInvalidTextureUrl =
    /\.load\.(?:image|spritesheet|atlas)\s*\(\s*['"`][^'"`]+['"`]\s*,\s*['"]#['"]\s*\)/i.test(code);

  const definedTextureKeys = new Set();

  const textureDefinitionPatterns = [
    /\.load\.(?:image|svg|spritesheet|atlas)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
    /\.generateTexture\s*\(\s*['"`]([^'"`]+)['"`]/gi,
    /\.textures\.(?:createCanvas|addCanvas|addImage|addBase64|addSpriteSheet)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
    /\.textureManager\.(?:addCanvas|addImage|addBase64|addSpriteSheet)\s*\(\s*['"`]([^'"`]+)['"`]/gi
  ];

  for (const pattern of textureDefinitionPatterns) {
    let match;

    while ((match = pattern.exec(code)) !== null) {
      definedTextureKeys.add(match[1]);
    }
  }

  // Variable से बनाई गई Texture Definitions भी पहचानें।
  const hasDynamicTextureDefinition =
    /\.load\.(?:image|svg|spritesheet|atlas)\s*\(\s*[a-z_$][\w$]*\s*,/i.test(code) ||
    /\.generateTexture\s*\(\s*[a-z_$][\w$]*\s*,/i.test(code) ||
    /\.textures\.(?:addCanvas|addImage|addBase64|addSpriteSheet)\s*\(\s*[a-z_$][\w$]*\s*,/i.test(code);

  const usedTextureKeys = [];

  const textureUsePattern =
    /\.(?:add\.(?:sprite|image)|physics\.add\.sprite)\s*\([^)]*?['"`]([^'"`]+)['"`]\s*\)/gi;

  let textureUseMatch;

  while ((textureUseMatch = textureUsePattern.exec(code)) !== null) {
    usedTextureKeys.push(textureUseMatch[1]);
  }

  const builtInTextureKeys = new Set([
    "__default",
    "__missing",
    "default"
  ]);

  const undefinedTextureKeys = usedTextureKeys.filter(key =>
    !definedTextureKeys.has(key) &&
    !builtInTextureKeys.has(key)
  );

  console.log("TEXTURE VALIDATION DETAILS:", {
    definedTextureKeys: [...definedTextureKeys],
    usedTextureKeys,
    undefinedTextureKeys,
    hasDynamicTextureDefinition
  });

  if (hasInvalidTextureUrl) {
    missing.push("Invalid Phaser Texture URL");
  }

  // Missing Texture की सही जाँच
  if (undefinedTextureKeys.length > 0) {
    missing.push("Missing or undefined Phaser Texture");
  }
    
// Jungle Environment Validation
const isJungle =
  /\b(jungle|forest|wild forest|tropical forest)\b|जंगल|वन/i.test(request);

if (isJungle) {
  // पेड़ और पत्तियों से जुड़े Assets
  const hasTrees =
    /tree|trees|trunk|leaves|foliage|canopy|wood|bark|palm|oak|pine|jungle_tree_/i.test(code);

  // झाड़ियाँ, घास और बेलें
  const hasPlants =
    /bush|bushes|grass|vine|vines|vegetation|jungle_bush_|jungle_grass_|jungle_vine_/i.test(code);

  // SVG Artwork या SVG Image Data
  const hasSvgArtwork =
    /<svg[\s>]|data:image\/svg\+xml|image\/svg\+xml|svg+xml/i.test(code);

  // Phaser में Image Load और Display
  const hasImageLoading =
    /\.load\.image\s*\(/i.test(code);

  const hasImageDisplay =
    /\.add\.image\s*\(/i.test(code);

  console.log("JUNGLE VALIDATION DETAILS:", {
    hasTrees,
    hasPlants,
    hasSvgArtwork,
    hasImageLoading,
    hasImageDisplay
  });

  if (
    !hasTrees ||
    !hasPlants ||
    !hasSvgArtwork ||
    !hasImageLoading ||
    !hasImageDisplay
  ) {
    missing.push("Jungle Environment");
  }
}
    
  // Game Genre पहचानें
  const isPuzzle =
    /\b(puzzle|chess|card game|matching game|match-?3|sudoku|board game)\b|सुडोकू|पहेली/.test(request);

  const isRacing =
    /\b(racing|race|car|bike|driving|kart)\b|रेसिंग/.test(request);

  const isPlatformer =
    /\b(platformer|platform game|jump|jumping)\b|कूद/.test(request);

  const isShooter =
    /\b(shooter|shooting game|first person shooter|fps)\b|शूटिंग गेम/.test(request);

  const isCricket =
    /\bcricket\b|क्रिकेट/.test(request);

  const isFootball =
    /\b(football|soccer)\b|फुटबॉल/.test(request);

  const isFighting =
    /\b(fighting game|beat 'em up)\b|फाइटिंग गेम/.test(request);

  // Player और Movement
  if (!isPuzzle && (
    !has(/\b(player|hero|character|vehicle|car|kart|batter|bowler|avatar)\b/) ||
    !has(/setvelocity|velocity|cursors|arrowleft|keydown|movement|steer|moveplayer|pointermove|touchmove/)
  )) {
    missing.push("Player Movement");
  }

  // Jump
  if (isPlatformer &&
      !has(/jump|spacebar|setvelocityy|velocity\.y|jumpforce/)) {
    missing.push("Jump System");
  }

  // Double Jump केवल माँगने पर
  if (/double\s*jump|doublejump|two jumps|2 jumps|डबल जंप|दो बार कूद/.test(request)) {
    if (!has(/double.?jump|jumpsleft|jumpsremaining|jumpcount|can.?double.?jump|extra.?jump/)) {
      missing.push("Double Jump System");
    }
  }

  // Mobile Controls केवल माँगने पर
  const mobileRequested =
    /mobile|touch controls|touchscreen|android|मोबाइल|टच कंट्रोल/.test(request);

  if (mobileRequested &&
      !has(/pointerdown|pointer\.down|touchstart|ontouchstart|addpointer|pointerup|touchend/)) {
    missing.push("Mobile Controls");
  }

  // Genre-specific Gameplay
  if (isRacing && !has(/accelerat|brake|steer|vehicle|car\.x|speed/)) {
    missing.push("Racing Controls");
  }

  if (isShooter && !has(/fire|shoot|bullet|projectile|weapon|aim/)) {
    missing.push("Shooting Controls");
  }

  if (isCricket && !has(/bat|shot|wicket|run|bowling/)) {
    missing.push("Cricket Gameplay");
  }

  if (isFootball && !has(/ball|goal|kick|shoot|pass/)) {
    missing.push("Football Gameplay");
  }

  if (isFighting && !has(/punch|kick|attack|block|combo/)) {
    missing.push("Fighting Gameplay");
  }

  if (isPuzzle && !has(/puzzle|match|tile|board|solve|piece|grid/)) {
    missing.push("Puzzle Gameplay");
  }

  // Enemy केवल माँगने पर
  if (/\b(enemy|enemies|monster|opponent|foe)\b|दुश्मन/.test(request)) {
    if (!has(/enemy|enemies|monster|opponent|foe/)) {
      missing.push("Enemy System");
    }
  }

  // Enemy Chase AI
  if (/enemy.{0,25}(chase|follow|hunt)|chase.{0,25}enemy|दुश्मन.{0,20}(पीछा|पीछे)/.test(request) &&
      !has(/chase|follow|movetoobject|player\.x|target\.x|distance/)) {
    missing.push("Enemy Chase AI");
  }

  // Coin Collection
  if (/\b(coins?|collectibles?|treasure)\b|सिक्के|खजाना/.test(request)) {
    const hasCollectible = has(/coin|collectible|treasure/);
    const hasCollectionLogic = has(/overlap|collider|collectcoin|collectitem|oncollect|pickup|score\s*(\+\+|\+=|=)|addscore|updatescore/);
    const hasRemoval = has(/destroy\s*\(|remove\s*\(|disablebody\s*\(|setactive\s*\(\s*false|setvisible\s*\(\s*false|killandhide|splice\s*\(|body\.enable\s*=\s*false|active\s*=\s*false/);

    if (!hasCollectible || !hasCollectionLogic || !hasRemoval) {
      missing.push("Working Coin Collection System");
    }
  }

  // Health और Damage
  if (/\b(health|damage|life|lives|hit points|hp)\b|हेल्थ|स्वास्थ्य/.test(request)) {
    if (!has(/health|lives|hitpoints|hit.?points|\bhp\b/) ||
        !has(/damage|takedamage|health\s*(--|-=|=)|lives\s*(--|-=|=)|hitpoints\s*(--|-=|=)/)) {
      missing.push("Health and Damage");
    }
  }

  // Score
  if (/\bscore\b|स्कोर/.test(request) &&
      !has(/score|points|addscore|updatescore/)) {
    missing.push("Score System");
  }

  // Exit / Level Complete
  if (/\b(exit|goal|finish|level complete|victory)\b|निकास|मंजिल पूरी/.test(request) &&
      !has(/exit|goal|finish|levelcomplete|gamewon|wingame|victory|nextlevel/)) {
    missing.push("Exit / Level Complete");
  }

  // Game Over / Restart
  if (/game\s*over|gameover|restart|पुनः शुरू|दोबारा शुरू/.test(request) &&
      !has(/game\s*over|gameover|restart|scene\.restart|location\.reload/)) {
    missing.push("Game Over / Restart");
  }

  // Boss System
  if (/\bboss\b|बॉस/.test(request)) {
    if (!has(/boss/)) missing.push("Boss Enemy");

    if (!has(/boss.{0,30}(health|hp)|(?:health|hp).{0,30}boss/)) {
      missing.push("Boss Health System");
    }

    if (!has(/damageboss|boss.{0,30}(damage|health\s*-=|hp\s*-=)|(?:damage|attack).{0,30}boss/)) {
      missing.push("Boss Damage System");
    }
  }

  // Pause
  if (/\bpause\b|रोकें|रोकना/.test(request) &&
      !has(/pausegame|scene\.pause|world\.pause|game\.paused\s*=\s*true|ispaused/)) {
    missing.push("Pause System");
  }

  // Resume
  if (/\bresume\b|जारी रखें|फिर शुरू/.test(request) &&
      !has(/resumegame|scene\.resume|world\.resume|game\.paused\s*=\s*false|ispaused\s*=\s*false/)) {
    missing.push("Resume System");
  }

  return {
    valid: missing.length === 0,
    missing
  };
    }
                      
async function callGemini(prompt) {
  if (!GEMINI_API_KEY) {
    throw new Error(
      "GEMINI_API_KEY is missing in Render environment."
    );
  }

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.35,
        maxOutputTokens: 65536
      }
    })
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.error?.message ||
      `Gemini request failed with HTTP ${response.status}`;

    throw new Error(message);
  }

  const output =
    data?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("") || "";

  if (!output.trim()) {
    throw new Error(
      "Gemini returned an empty response. Please try again."
    );
  }
  
  try {
    return JSON.parse(output);
  } catch (error) {
    const candidate = data?.candidates?.[0] || {};
    const finishReason = candidate.finishReason || "unknown";

    console.error("GEMINI JSON PARSE ERROR:", {
      finishReason,
      outputLength: output.length,
      finishMessage: candidate.finishMessage || null,
      outputEnd: output.slice(-500)
    });

    if (finishReason === "MAX_TOKENS") {
      throw new Error(
        "Gemini response was truncated because MAX_TOKENS was reached."
      );
    }

    throw new Error(
      `Gemini returned invalid JSON. Finish reason: ${finishReason}. Output length: ${output.length}`
    );
  } 
}

async function githubRequest(
  path,
  options = {},
  readJsonBody = true
) {
  if (!GH_ACTIONS_TOKEN) {
    throw new Error(
      "GH_ACTIONS_TOKEN is missing in Render environment."
    );
  }

  const response = await fetch(`${GH_API}${path}`, {
    ...options,
    headers: {
      ...GH_HEADERS,
      ...(options.headers || {})
    }
  });

  // APK ZIP download: Body को पहले मत पढ़ें
  if (!readJsonBody) {
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");

      let errorData = {};

      try {
        errorData = errorText
          ? JSON.parse(errorText)
          : {};
      } catch {
        errorData = { message: errorText };
      }

      throw new Error(
        errorData?.message ||
        `GitHub request failed with HTTP ${response.status}`
      );
    }

    return { response, data: {} };
  }

  // सामान्य JSON requests
  const text = await response.text();
  let data = {};

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text };
  }

  if (!response.ok) {
    throw new Error(
      data?.message ||
      `GitHub request failed with HTTP ${response.status}`
    );
  }

  return { response, data };
}
  
app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "AI App Builder Gemini Backend"
  });
});

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "AI App Builder Gemini Backend",
    geminiKeyConfigured: Boolean(GEMINI_API_KEY),
    githubTokenConfigured: Boolean(GH_ACTIONS_TOKEN),
    model: GEMINI_MODEL
  });
});

app.post("/api/generate", async (req, res) => {
  try {
    const idea = String(req.body?.idea || "").trim();
    const appName = String(
      req.body?.appName || "My AI App"
    ).trim();
    const theme = String(
      req.body?.theme || "Modern"
    ).trim();
    const engine = String(
      req.body?.engine || "auto"
    ).trim().toLowerCase();

    if (!idea) {
      return res.status(400).json({
        ok: false,
        error: "Please enter your app idea."
      });
    }

    if (!GEMINI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "GEMINI_API_KEY is missing in Render environment."
      });
    }

    if (!Object.hasOwn(ENGINE_CATALOG, engine)) {
      return res.status(400).json({
        ok: false,
        error: "Unsupported engine selection."
      });
    }

    const actualEngine = selectedEngine(idea, engine);

let generated = await callGemini(
  makePrompt({
    idea,
    appName,
    theme,
    engine: actualEngine
  })
);

let html = cleanHtml(generated.html);

if (!isCompleteHtml(html)) {
  console.error("GENERATE HTML ERROR:", {
    engine: actualEngine,
    htmlLength: html.length,
    generatedKeys: Object.keys(generated || {})
  });

  return res.status(502).json({
    ok: false,
    error:
      "AI did not return a complete HTML app. Please try again."
  });
}

// केवल Phaser 2D गेम के फीचर जाँचें
if (actualEngine === "phaser") {
  let check = validateGeneratedGame(html, idea);

  // कोई फीचर गायब हो तो AI से एक बार ठीक करवाएँ
  if (!check.valid) {
    console.log("Missing game features:", check.missing);
     
 const repairPrompt = `
You are an expert Phaser 3 game developer and game repair engineer.

Your task is to repair the EXISTING game HTML.
Do not create an unrelated game or replace the game with a demo.

USER GAME REQUEST:
${idea}

MISSING FEATURES:
${check.missing.join(", ")}

IMPORTANT RULES:
- Fix every feature listed in MISSING FEATURES.
- Preserve all existing working gameplay.
- Preserve the existing Player, controls, physics and game layout.
- Do not remove existing working features.
- Do not create duplicate Player characters.
- Use Phaser 3 APIs correctly.
- Add real executable JavaScript code, not comments or descriptions.
- Put all new game logic inside the correct Phaser scene methods.
- Return the complete updated standalone HTML document.

${check.missing.some((item) => item.includes("Texture")) ? `
PHASER TEXTURE FIX (REQUIRED):

- Inspect every texture key used by add.sprite(), add.image()
  and physics.add.sprite().
- Define every texture before using it.
- Use direct string keys in texture definitions.
- Do not use variable names as texture keys.
- For example:
  this.load.image('player', playerDataUri);
  this.load.image('jungle_tree_1', treeDataUri);
  this.load.image('jungle_bush_1', bushDataUri);
- Use valid embedded SVG data URIs for illustrated assets.
- Every used texture key must have a matching definition.
- Do not use external image URLs or placeholder URLs.
- Do not use undefined texture keys.
- Keep existing valid textures and gameplay intact.
- Return complete working HTML.
` : ""}

${check.missing.includes("Jungle Environment") ? `
JUNGLE ENVIRONMENT FIX (REQUIRED):

- Create genuine illustrated 2D jungle artwork using SVG assets.
- Do not draw trees, bushes or plants using primitive Canvas shapes.
- Create separate detailed SVG image assets for:
  jungle_tree_1, jungle_tree_2, jungle_bush_1,
  jungle_grass_1, jungle_vine_1 and jungle_rock_1.

- Every SVG must contain detailed artwork with:
  layered leaves, visible branches, roots, natural textures,
  highlights, shadows, gradients and clean outlines.

- Create a beautiful multi-layer jungle background containing:
  distant mountains, dense jungle trees, vines,
  bushes, grass, rocks and foreground plants.

- Create at least 5 visible jungle trees.
- Create at least 3 different visible plant decorations.
- Place trees and plants at different positions and depths.
- Add parallax scrolling to background layers where appropriate.

- Store SVG artwork as self-contained SVG strings.
- Convert each SVG string into a valid data URI using
  encodeURIComponent(svgString).
- Load each image through Phaser's asset loader using
  this.load.image(key, dataUri) inside preload().
- Use the loaded texture keys in create() with this.add.image().
- Ensure all assets are loaded before creating game objects.
- Use unique texture keys and prevent duplicate loading.

- Keep all essential graphics embedded locally.
- Do not use external image URLs.
- Do not use emojis, plain rectangles or circles as final artwork.
- Do not replace illustrated graphics with basic Canvas drawings.
- Actually display every required asset in the game scene.
- Keep existing Player, Enemy, physics and gameplay intact.
- Return complete working HTML.
` : ""}

${check.missing.includes("Enemy System") || check.missing.includes("Enemy Chase AI") ? `
ENEMY SYSTEM FIX (REQUIRED):

- Create at least one visible Enemy separate from the Player.
- Create the Enemy using a valid Phaser texture.
- Add the Enemy to the correct Phaser physics group or physics body.
- Give the Enemy its own x and y position.
- Implement automatic patrol movement.
- Make the Enemy turn around at patrol boundaries.
- If the requested game requires chasing, make the Enemy follow the Player.
- Use actual distance or position calculations for chase behavior.
- Add collision between Enemy and platforms or ground.
- Keep Enemy inside the playable game world.
- Prevent duplicate Enemy creation.
- Do not use the Player object as the Enemy.
- Add real Enemy movement code inside the scene update() function.
- Ensure the Enemy is visible and moving during gameplay.
` : ""}

${check.missing.includes("Health and Damage") ? `
HEALTH AND DAMAGE FIX (REQUIRED):

- Add a real Player health variable, for example playerHealth.
- Set a sensible starting health value, such as 100.
- Create a visible health display on the game screen.
- Detect actual collision or overlap between Player and Enemy.
- Apply damage when the Player touches an Enemy.
- Create a takeDamage() function or equivalent working logic.
- Prevent damage from being applied every frame during one continuous contact.
- Use a short damage cooldown or invulnerability timer.
- Update the health display whenever health changes.
- Do not allow health to go below zero.
- When health reaches zero, trigger a real Game Over state.
- Stop or disable Player movement after Game Over.
- Make sure the health system works during actual gameplay.
` : ""}

${check.missing.includes("Working Coin Collection System") ? `
COIN COLLECTION FIX (REQUIRED):

- Create visible Coin collectibles in the game.
- Use valid Phaser textures for every Coin.
- Add Coins to a Phaser physics group or equivalent.
- Create real Player-Coin overlap detection using physics.add.overlap().
- When Player touches a Coin, call a collectCoin() function.
- Increase the score by 10 for each collected Coin.
- Update the visible score display immediately.
- Remove the collected Coin using coin.destroy().
- Prevent the same Coin from increasing the score more than once.
- Keep uncollected Coins visible.
- Make sure Coin collection works during actual gameplay.
` : ""}

${check.missing.includes("Score System") ? `
SCORE SYSTEM FIX (REQUIRED):

- Create a working score variable.
- Display the score on the game screen.
- Update the score when the Player completes the relevant action.
- Make sure the displayed score always matches the actual score.
` : ""}

${check.missing.includes("Player Movement") ? `
PLAYER MOVEMENT FIX (REQUIRED):

- Ensure exactly one playable Player exists.
- Add working left and right movement.
- Add keyboard controls.
- Add working mobile touch controls.
- Use Phaser physics velocity or suitable movement logic.
- Keep the Player inside the game world.
` : ""}

${check.missing.includes("Jump System") ? `
JUMP SYSTEM FIX (REQUIRED):

- Add a working jump action.
- Allow jumping only when the Player is on the ground.
- Use Phaser Arcade Physics velocity.
- Ensure gravity and ground collision work correctly.
` : ""}

${check.missing.includes("Exit / Level Complete") ? `
EXIT AND LEVEL COMPLETE FIX (REQUIRED):

- Add a visible Exit or Goal object.
- Detect when the Player reaches the Exit.
- Display a Level Complete or Victory message.
- Stop normal gameplay after winning.
` : ""}

EXISTING GAME HTML:
${html}

REPAIR INSTRUCTIONS:

1. Read the entire existing HTML and JavaScript carefully.
2. Find the actual missing game features.
3. Implement every requested repair using working Phaser code.
4. Reuse existing Player, Enemy, Coin and game objects when possible.
5. Do not create duplicate event handlers or physics bodies.
6. Keep all existing mobile and keyboard controls working.
7. Keep existing game levels and gameplay intact.
8. Do not use external image URLs for essential game objects.
9. Do not use fake placeholder features.
10. Return one complete HTML document, not code snippets.

FINAL CHECK:
- Jungle graphics must actually render.
- Enemy must actually appear and move.
- Player health must decrease after Enemy damage.
- Coins must disappear after collection.
- Score must increase after collecting Coins.
- All repaired features must work in the actual Phaser game.
- The HTML must contain complete opening and closing html tags.

Return ONLY valid JSON:
{
  "appName": "${appName}",
  "summary": "Repaired game",
  "features": [],
  "html": "COMPLETE UPDATED HTML HERE"
}
`;
      
    try {
      const repaired = await callGemini(repairPrompt);
    
if (repaired && repaired.html) {
const repairedHtml = cleanHtml(repaired.html);

if (!isCompleteHtml(repairedHtml)) {
throw new Error("Gemini repair returned incomplete HTML.");
}

// पुराने गेम के फीचर और नए गेम के फीचर की तुलना
const repairedCheck = validateGeneratedGame(
repairedHtml,
idea
);

const lostFeatures = repairedCheck.missing.filter(
feature => !check.missing.includes(feature)
);

if (lostFeatures.length > 0) {
console.warn(
"REPAIR REJECTED - EXISTING FEATURES LOST:",
lostFeatures
);

// पुराने HTML को सुरक्षित रखें
} else {
generated = {
...generated,
...repaired
};

html = repairedHtml;
check = repairedCheck;

console.log("GAME REPAIR ACCEPTED:", check.missing);
}
}

// दोबारा जाँच
check = validateGeneratedGame(html, idea);

console.log(
"FINAL MISSING FEATURES AFTER REPAIR:",
check.missing
);
  
    } catch (repairError) {
      console.error("GAME REPAIR ERROR:", repairError);
    }

    // अभी भी फीचर गायब हैं तो अधूरे गेम को सफल न दिखाएँ
    if (!check.valid) {
      return res.status(502).json({
        ok: false,
        error:
          "AI could not implement all required game features. Please try generating again.",
        missingFeatures: check.missing
      });
    }
  }
}
    
    if (actualEngine === "phaser") {
  html = embedLocalPhaser(html);
    }

    return res.json({
      ok: true,
      appName: generated.appName || appName,
      summary: generated.summary || "",
      features: Array.isArray(generated.features)
        ? generated.features
        : [],
      engine: actualEngine,
      html,
      scene3d:
        actualEngine === "threejs" &&
        Array.isArray(generated.scene3d)
          ? generated.scene3d
          : []
      
     ,
     scene2d:
       actualEngine === "phaser"
         ? sanitizeScene2d(generated.scene2d, appName)
         : null
      
    });
  } catch (error) {
    console.error("Generate error:", error);

    return res.status(500).json({
      ok: false,
      error: error.message || "Failed to generate app."
    });
  }
});

app.post("/api/edit-app", async (req, res) => {
  try {
    const idea = String(req.body?.idea || "").trim();
    const appName = String(
      req.body?.appName || "My AI App"
    ).trim();
    const html = cleanHtml(req.body?.html);
    const editRequest = String(
      req.body?.editRequest || req.body?.instruction || ""
    ).trim();

    if (!GEMINI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "GEMINI_API_KEY is missing in Render environment."
      });
    }

    if (!html || !isCompleteHtml(html)) {
      return res.status(400).json({
        ok: false,
        error: "Please provide the complete existing HTML app."
      });
    }

    if (!editRequest) {
      return res.status(400).json({
        ok: false,
        error: "Please describe the changes you want."
      });
    }

    const prompt = `
You are editing an existing application.

App name: ${appName}
Original idea: ${idea}
User's requested changes: ${editRequest}

Update the supplied HTML app. Keep all existing working features
unless the user asks to change them. Implement the requested changes.
Return ONLY valid JSON:
{
  "appName": "string",
  "summary": "string",
  "html": "complete standalone HTML document",
  "features": ["string"]
}

Existing HTML:
${html}
`;

    const generated = await callGemini(prompt);
    const updatedHtml = cleanHtml(generated.html);

    if (!isCompleteHtml(updatedHtml)) {
      return res.status(502).json({
        ok: false,
        error: "AI did not return a complete edited app."
      });
    }

    return res.json({
      ok: true,
      appName: generated.appName || appName,
      summary: generated.summary || "",
      features: Array.isArray(generated.features)
        ? generated.features
        : [],
      html: updatedHtml
    });
  } catch (error) {
    console.error("Edit app error:", error);

    return res.status(500).json({
      ok: false,
      error: error.message || "Failed to edit app."
    });
  }
});

app.post("/api/build", async (req, res) => {
  try {
    const idea = String(req.body?.idea || "").trim();
    const appName = String(
      req.body?.appName || req.body?.app_name || "My AI App"
    ).trim();
    const html = cleanHtml(req.body?.html);

    if (!idea) {
      return res.status(400).json({
        ok: false,
        error: "Please provide the app idea."
      });
    }

    if (!GH_ACTIONS_TOKEN) {
      return res.status(500).json({
        ok: false,
        error: "GH_ACTIONS_TOKEN is missing in Render environment."
      });
    }

    if (!html || !isCompleteHtml(html)) {
      return res.status(400).json({
        ok: false,
        error:
          "Complete HTML is required. Generate the app before building APK."
      });
    }

    const appHtmlGzipB64 = gzipSync(
      Buffer.from(html, "utf8")
    ).toString("base64");

    const dispatchPath =
      `/repos/${OWNER}/${REPO}/actions/workflows/` +
      `${WORKFLOW}/dispatches`;

    const dispatchResponse = await fetch(
      `${GH_API}${dispatchPath}`,
      {
        method: "POST",
        headers: GH_HEADERS,
        body: JSON.stringify({
          ref: "main",
          inputs: {
            idea,
            app_name: appName
          }
        })
      }
    );

    if (!dispatchResponse.ok) {
      const errorText = await dispatchResponse.text();

      throw new Error(
        `GitHub could not start APK build: ${errorText}`
      );
    }

    lastBuildRequestedAt = Date.now();
    lastBuildRunId = null;

    return res.json({
      ok: true,
      message: "APK build started.",
      appName,
      statusUrl: `${BACKEND_URL}/api/build-status`
    });
  } catch (error) {
    console.error("Build error:", error);

    return res.status(500).json({
      ok: false,
      error: error.message || "Could not start APK build."
    });
  }
});

app.get("/api/build-status", async (_req, res) => {
  try {
    const path =
      `/repos/${OWNER}/${REPO}/actions/workflows/` +
      `${WORKFLOW}/runs?per_page=10`;

    const { data } = await githubRequest(path);

    const runs = Array.isArray(data.workflow_runs)
      ? data.workflow_runs
      : [];

    let run = null;

    if (lastBuildRunId) {
      run = runs.find(
        (item) => item.id === lastBuildRunId
      ) || null;
    }

    if (!run && lastBuildRequestedAt > 0) {
      const earliestTime = lastBuildRequestedAt - 15000;

      run = runs.find((item) => {
        return (
          new Date(item.created_at).getTime() >= earliestTime
        );
      }) || null;
    }

    if (!run) {
      return res.json({
        ok: true,
        status: "waiting",
        message: "Waiting for GitHub Actions to start the build."
      });
    }

    lastBuildRunId = run.id;

    if (run.status !== "completed") {
      return res.json({
        ok: true,
        status: run.status || "in_progress",
        runId: run.id,
        message: "APK is being built."
      });
    }

    if (run.conclusion !== "success") {
      return res.json({
        ok: true,
        status: "failed",
        runId: run.id,
        message: "APK build failed. Check GitHub Actions logs."
      });
    }

    const artifactsPath =
      `/repos/${OWNER}/${REPO}/actions/runs/` +
      `${run.id}/artifacts`;

    const { data: artifactData } =
      await githubRequest(artifactsPath);

    const artifacts = Array.isArray(artifactData.artifacts)
      ? artifactData.artifacts
      : [];

    const artifact = artifacts.find((item) => {
      return (
        item.name.toLowerCase() === "myapp-apk" &&
        !item.expired
      );
    });

    if (!artifact) {
      return res.json({
        ok: true,
        status: "completed",
        runId: run.id,
        message:
          "Build succeeded, but the Myapp-APK artifact was not found."
      });
    }

    return res.json({
      ok: true,
      status: "success",
      runId: run.id,
      message: "APK build completed.",
      downloadUrl:
        `${BACKEND_URL}/api/apk-download?run_id=${run.id}`,
      artifactName: artifact.name
    });
  } catch (error) {
    console.error("Build status error:", error);

    return res.status(500).json({
      ok: false,
      error: error.message || "Could not check build status."
    });
  }
});

app.get("/api/apk-download", async (req, res) => {
  try {
    const runId = String(req.query?.run_id || "").trim();

    if (!/^\d+$/.test(runId)) {
      return res.status(400).json({
        ok: false,
        error: "A valid run_id is required."
      });
    }

    const artifactsPath =
      `/repos/${OWNER}/${REPO}/actions/runs/` +
      `${runId}/artifacts`;

    const { data } = await githubRequest(artifactsPath);

    const artifacts = Array.isArray(data.artifacts)
      ? data.artifacts
      : [];

    const artifact = artifacts.find((item) => {
      return (
        item.name.toLowerCase() === "myapp-apk" &&
        !item.expired
      );
    });

    if (!artifact) {
      return res.status(404).json({
        ok: false,
        error: "APK artifact not found or expired."
      });
    }

    const zipPath =
      `/repos/${OWNER}/${REPO}/actions/artifacts/` +
      `${artifact.id}/zip`;

    const { response } = await githubRequest(zipPath, {}, false);

    const zipBuffer = Buffer.from(
      await response.arrayBuffer()
    );

    res.setHeader(
      "Content-Type",
      "application/zip"
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Myapp-APK.zip"`
    );

    return res.send(zipBuffer);
  } catch (error) {
    console.error("APK download error:", error);

    return res.status(500).json({
      ok: false,
      error: error.message || "Could not download APK artifact."
    });
  }
});

app.listen(PORT, () => {
  console.log(
    `AI App Builder backend running on port ${PORT}`
  );
});
