import "dotenv/config";
import express from "express";
import cors from "cors";
import { gzipSync } from "node:zlib";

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

  const allowedTypes = [
  "Player",
  "Enemy",
  "Platform",
  "Coin",
  "Exit",
  "Wall",
  "Car",
  "Road",
  "Ball",
  "Goal",
  "Hoop",
  "Paddle",
  "Brick",
  "Bullet",
  "Weapon",
  "PowerUp",
  "Checkpoint",
  "Door",
  "Key",
  "NPC",
  "Boss",
  "Obstacle",
  "Tree",
  "Building",
  "Water",
  "Food",
  "Card",
  "Target",
  "Projectile",
  "Collectible",
  "Custom"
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

  const safeLayers = layers.length
    ? layers
    : defaultLayers;
  
  const fallbackLayer = safeLayers.includes("Gameplay")
    ? "Gameplay"
    : safeLayers[0];

  const objects = Array.isArray(scene.objects)
    ? scene.objects
        .filter(item =>
          item &&
          allowedTypes.includes(item.type)
        )
        .slice(0, 150)
        .map(item => {
          const number = (value, fallback, min, max) => {
            const n = Number(value);
            return Number.isFinite(n)
              ? Math.max(min, Math.min(max, n))
              : fallback;
          };

          const layer = safeLayers.includes(item.layer)
            ? item.layer
            : fallbackLayer;

          const background =
            typeof item.background === "string" &&
            /^#[0-9a-f]{3,8}$/i.test(item.background)
              ? item.background
              : "#5577aa";

          return {
            type: item.type,
            emoji: String(item.emoji || "").slice(0, 8),
            name: String(item.name || item.type).slice(0, 60),
            layer,
            left: number(item.left, 100, 0, 100000) + "px",
            top: number(item.top, 100, 0, 100000) + "px",
            width: number(item.width, 40, 10, 2000) + "px",
            height: number(item.height, 40, 10, 2000) + "px",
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
          x: Math.max(0, Math.min(100000, Number(tile.x) || 0)),
          y: Math.max(0, Math.min(100000, Number(tile.y) || 0)),
          type: tile.type,
          layer: safeLayers.includes(tile.layer)
            ? tile.layer
            : fallbackLayer
        }))
    : [];

  return {
    name: String(scene.name || appName).slice(0, 80),
    objects,
    tiles,
    events: [],
    layers: safeLayers,
    currentLayer: safeLayers.includes(scene.currentLayer)
      ? scene.currentLayer
      : fallbackLayer,
    hiddenLayers: [],
    lockedLayers: [],
    layerOpacities: {}
  };
}
                         
function isGameIdea(idea) {
  return /\b(game|gaming|3d|2d|racing|race|car race|football|soccer|cricket|shooting|shooter|runner|endless runner|platformer|basketball|bike race|driving|fight|fighting|adventure|arcade|puzzle|chess|cards|card game|match|survival|horror|simulation|simulator|tycoon|board game|word game|quiz)\b|गेम|खेल|रेसिंग|क्रिकेट|फुटबॉल|पहेली|शूटिंग|एडवेंचर/i.test(
    String(idea || "")
  );
}

function selectedEngine(idea, engine) {
  const text = String(idea || "").toLowerCase();

  if (engine === "phaser") return "phaser";
  if (engine === "threejs") return "threejs";

  if (engine === "auto") {
    // यूजर ने साफ 2D कहा है
    if (/\b2d\b|two dimensional|2-d/.test(text)) {
      return "phaser";
    }

    // यूजर ने साफ 3D कहा है
    if (/\b3d\b|three dimensional|3-d|open world|first person|pubg style|realistic 3d/.test(text)) {
      return "threejs";
    }

    // सामान्य गेम के लिए 2D
    return isGameIdea(idea) ? "phaser" : "html";
  }

  return engine;
}

function makePrompt({ idea, appName, theme = "Modern", engine = "auto" }) {
  const userIdea = String(idea || "").trim();
  const name = String(appName || "My AI App").trim();
  const design = String(theme || "Modern");

  const gamePattern =
  /\b(game|gaming|3d|2d|racing|race|car game|bike game|football|soccer|cricket|shooting|shooter|adventure|open world|platformer|runner|puzzle|chess|cards|survival|horror|fighting|battle|simulation|tycoon)\b|गेम|खेल|रेसिंग|क्रिकेट|फुटबॉल|शूटिंग|एडवेंचर/i;

const isGame = gamePattern.test(userIdea);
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
  "engine": "phaser",
  "html": "<!DOCTYPE html>...complete HTML...</html>",
  "scene3d": [],
  "scene2d": {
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
  }
}

IMPORTANT:
- The html field is REQUIRED and must never be omitted.
- Always return a complete playable HTML game.
- For Phaser, scene3d must be an empty array.
- For Phaser, scene2d must contain the generated 2D scene.
- Never return only scene2d or scene3d.
- Return all fields in the same JSON response.
- Escape all HTML characters correctly for JSON.

${chosenEngine === "threejs" ? `
For every 3D game, scene3d must contain
the actual 3D game objects needed for its initial scene.

Use only these kind values:
"cube", "sphere", "ground", "wall".

Every scene3d object must include:
name, kind, color, position, rotation, scale.

The first object must be the Player.
Create a detailed 3D game scene.
Generate at least 12 to 20 scene objects whenever appropriate.
` : `
For Phaser 2D games:
- IMPORTANT: Keep the generated HTML and JavaScript compact.
- NEVER generate Base64 images or data:image URLs.
- NEVER embed large image files, SVG data URLs or image spritesheets.
- Do not generate image assets as long encoded strings.
- Create all simple game visuals using Phaser Graphics and shapes.
- Use this.add.graphics(), fillStyle(), fillRect(), fillCircle()
  and lineStyle() for drawing objects.
- Use small CSS gradients and Phaser shapes for decoration.
- Keep the complete HTML game code reasonably compact.
- Do not repeat CSS, JavaScript functions or event listeners.

JUNGLE ENVIRONMENT:
- For jungle or forest games, create a visible jungle environment.
- Draw multiple trees using Phaser Graphics.
- Draw tree trunks using fillRect().
- Draw green tree leaves using fillCircle().
- Draw bushes, grass and vines using Phaser Graphics.
- Add a forest background using simple shapes and gradients.
- Place decorations behind the player and enemies.
- Use actual visible drawing code, not only comments or variable names.
- Do not use Base64 images for jungle decorations.
- Create a genuine playable 2D game.
- Use HTML Canvas or DOM.
- Implement 2D movement, collision and game mechanics.
- COIN COLLECTION SYSTEM:
  - When the game idea requires coins, create actual collectible coins.
  - Create a Phaser physics group for coins.
  - Spawn coins at suitable positions in the game world.
  - Add a real physics overlap between the Player and the Coins group.
  - When the Player touches a coin:
    1. Remove or disable that coin.
    2. Increase the player's score by 10.
    3. Update the visible score display immediately.
    4. Play a collection effect or sound if available.
  - A collected coin must not be collectible again.
  - Coins must work during actual gameplay, not just appear as decoration.
  - Do not add this system when coins are not part of the requested game. 
- Every 2D game MUST have mobile touch controls
  designed for its actual game genre.
- Do not force LEFT, RIGHT and JUMP on every game.
- Platformer: LEFT, RIGHT, JUMP and ATTACK when needed.
- Racing: STEER LEFT, STEER RIGHT, ACCELERATE and BRAKE.
- Shooting: MOVE, AIM, FIRE and RELOAD when needed.
- Football: MOVE, PASS, SHOOT and SPRINT.
- Cricket: LEFT, RIGHT, SHOT and RUN.
- Fighting: LEFT, RIGHT, PUNCH, KICK and BLOCK.
- Puzzle: controls must match the puzzle rules.
- Adventure: MOVE, JUMP, ATTACK and INTERACT when needed.
- Survival: MOVE, ATTACK, INTERACT and other required actions.
- Every control must operate the actual game.
- Support pointerdown, pointerup, pointercancel
  and pointerleave events.
- Prevent page scrolling while using game controls.
- Keep suitable keyboard controls working on desktop.
- Make all controls responsive for Android screens.
- Do not add irrelevant or decorative controls.
- Do not create any 3D objects.
- Return scene3d as an empty array.
- Also return a scene2d object for the existing 2D Editor.
- scene2d must contain:
  name, objects, tiles, events, layers, currentLayer.
- Each object must contain:
  type, emoji, name, layer, left, top, width, height, background.
- Allowed object types:
  Player, Enemy, Platform, Coin, Exit, Wall,
  Car, Road, Ball, Goal, Hoop, Paddle, Brick,
  Bullet, Weapon, PowerUp, Checkpoint, Door, Key,
  NPC, Boss, Obstacle, Tree, Building, Water,
  Food, Card, Target, Projectile, Collectible, Custom.
- left, top, width and height must be numeric pixel values, not strings.
  Example: left: 120, top: 200, width: 40, height: 40.
- Use only these tile types:
  grass, sand, water, stone.
- Each tile must contain:
  x, y, type, layer.
- Tile x and y must be numeric pixel positions.
- Use these layers:
  Background, Gameplay, Foreground, UI.
- Put the Player object first.
- Create a complete initial game scene with suitable objects and tiles.
- Return events as an empty array for this first integration step.
`}

For non-game apps, return an empty scene3d array.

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

If the user specifically asks for 2D:
- Build a genuine 2D game using Canvas or DOM.
- Implement the requested mechanics and collision rules.
- Do not force 3D into a 2D request.

For 3D games:
- Use Three.js.
- Create a scene, camera, renderer and lighting.
- Create appropriate terrain, environment and game objects.
- Add suitable player models and animations when feasible.
- Implement movement and collision detection.
- Include keyboard and mobile touch controls.
- Include start, pause, resume and restart.
- Include relevant score, health, timer or progress.
- Implement the game's actual objective.
- Keep rendering responsive on mobile devices.
- Handle missing network access or library load failures.

Avoid making every character, building, car or object
a plain colored cube.

A 3D game must have actual 3D rendering and gameplay.
A 2D game must have actual 2D gameplay.

Do not claim that complex commercial-quality graphics
or complete multiplayer features exist unless implemented.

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
  
  // Jungle Environment
  const isJungle =
    /\b(jungle|forest|wild forest|tropical forest)\b|जंगल|वन/i.test(request);

  if (isJungle) {
    const hasTrees =
      /tree|trees|trunk|leaves|foliage/i.test(code);

    const hasPlants =
      /bush|bushes|grass|vine|vines|vegetation/i.test(code);

    const hasDrawing =
      /fillcircle|fillrect|fillstyle|graphics|drawcircle|drawrect/i.test(code);

    if (!hasTrees || !hasPlants || !hasDrawing) {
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

  // Jungle Environment
  if (/\bjungle\b|\bforest\b|जंगल/.test(request) &&
      !has(/tree|trees|bush|vine|foliage|jungle|forest|drawtree|drawforest|forestbackground|junglebackground/)) {
    missing.push("Jungle Environment");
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
You are an expert Phaser 2D game developer.

Your task is to repair the existing game by implementing
EVERY missing feature listed below.

USER GAME REQUEST:
${idea}

MISSING FEATURES:
${check.missing.join(", ")}

EXISTING GAME HTML:
${html}

IMPORTANT RULES:
1. Read and understand the complete existing HTML and JavaScript.
2. Implement EVERY feature listed in MISSING FEATURES.
3. Do not skip any missing feature.
4. Preserve all existing working gameplay and visual design.
5. Do not remove existing player, enemies, levels or controls.
6. Do not create fake features or unused variables.
7. All new features must actually work during gameplay.
8. Use the existing Phaser scene and player wherever possible.
9. Avoid duplicate event listeners and duplicate game objects.
10. Keep the game responsive and playable on mobile.
11. Connect all buttons to real working functions.

FEATURE IMPLEMENTATION INSTRUCTIONS:

A. DOUBLE JUMP SYSTEM
If "Double Jump System" is missing:
- Add a jump counter such as jumpsLeft.
- Allow the player to jump twice before landing.
- Check jumpsLeft > 0 before allowing a jump.
- Decrease jumpsLeft after each jump.
- Reset jumpsLeft = 2 when the player touches the ground.
- Connect keyboard and mobile jump controls.
- Prevent unlimited jumping in the air.

B. COIN COLLECTION SYSTEM
If "Working Coin Collection System" is missing:
- Create a real Phaser physics group:
  const coins = this.physics.add.group();
- Create collectible coins using coins.create().
- Place coins at reachable positions in the level.
- Add player and coins physics overlap.
- When collected, destroy the coin.
- Increase score using score += 10 or equivalent.
- Update visible score using scoreText.setText().
- Prevent collecting the same coin more than once.

C. GAME OVER AND RESTART
If "Game Over / Restart" is missing:
- Detect when player health reaches zero.
- Stop player movement and enemy attacks.
- Display a visible Game Over message.
- Display a working Restart button.
- Restart the current game or scene when clicked.
- Reset player health, score and gameplay state correctly.

D. BOSS ENEMY
If "Boss Enemy" is missing:
- Create an actual boss enemy in the game.
- Give the boss a visible position and appearance.
- Make the boss move or attack the player.
- Add collision or attack interaction with the player.

E. BOSS HEALTH SYSTEM
If "Boss Health System" is missing:
- Add a bossHealth variable.
- Give the boss a maximum health value.
- Display a visible boss health bar.
- Update the health bar whenever boss health changes.
- Show boss defeat when health reaches zero.

F. BOSS DAMAGE SYSTEM
If "Boss Damage System" is missing:
- Add a working damageBoss() function.
- Player attacks must reduce boss health.
- Use boss.health -= damage or an equivalent real update.
- Prevent damage after the boss is defeated.
- Update the visible boss health bar immediately.

G. PAUSE SYSTEM
If "Pause System" is missing:
- Add a visible Pause button.
- Implement pauseGame().
- Stop gameplay, physics and enemy movement.
- Keep the pause interface visible.
- Do not freeze the interface needed to resume.

H. RESUME SYSTEM
If "Resume System" is missing:
- Add a visible Resume button.
- Implement resumeGame().
- Resume gameplay and physics correctly.
- Restore player and enemy movement.
- Prevent duplicate pause and resume listeners.

I. JUNGLE ENVIRONMENT
If "Jungle Environment" is missing:
- Add visible jungle background elements.
- Include trees, bushes, vines or foliage.
- Use actual Phaser images, sprites or drawing functions.
- Place decorations throughout the playable level.
- Ensure the environment is visible behind gameplay objects.

J. ENEMY SYSTEM
If "Enemy System" is missing:
- Create actual enemies using Phaser physics.
- Place enemies in the playable level.
- Ensure enemies interact with the player.

K. ENEMY CHASE AI
If "Enemy Chase AI" is missing:
- Make enemies detect the player's position.
- Make enemies move towards the player.
- Use Phaser physics movement.
- Stop or attack when close enough.

L. MOBILE CONTROLS
If "Mobile Controls" is missing:
- Add visible touch controls for movement and jumping.
- Use pointerdown, pointerup or touch events.
- Make controls work on Android mobile screens.
- Do not rely only on keyboard input.

M. OTHER MISSING FEATURES
For any other item in MISSING FEATURES:
- Identify the exact requested feature.
- Implement its actual gameplay logic.
- Connect it to the existing game.
- Make sure it works, not just appears visually.

FINAL VERIFICATION:
- Check every item in MISSING FEATURES one by one.
- Ensure all requested features are implemented.
- Ensure all buttons and controls work.
- Ensure no JavaScript syntax errors exist.
- Ensure the complete game remains playable.
- Return the complete updated HTML document.

Return ONLY valid JSON in this exact structure:
{
  "appName": "${appName}",
  "summary": "Updated game with repaired features",
  "features": [],
  "html": "COMPLETE HTML HERE"
}

Do not return markdown or explanations.
`;
  
    try {
      const repaired = await callGemini(repairPrompt);

      if (repaired && repaired.html) {
        generated = {
          ...generated,
          ...repaired
        };

        html = cleanHtml(repaired.html);
      }

      // दोबारा जाँच
      check = validateGeneratedGame(html, idea);
      
      console.log("FINAL MISSING FEATURES AFTER REPAIR:", check.missing);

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
            app_name: appName,
            app_html_gzip_b64: appHtmlGzipB64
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
