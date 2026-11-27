# Tabletop Clock — Board Game Turn Timer

A full-screen, across-the-table chess-style turn timer PWA built for **Catan** and other 2–6 player board games.

**Live App:** https://b-rob32.github.io/board-game-timer/

## Features
- **2–6 Players:** Pick player count and set a maximum total game duration (e.g., 60 minutes ÷ 4 players = 15:00 each).
- **Full-Screen Spotlight:** The entire screen fills with the active player's color and giant tabular digits that are easy to read from across the table.
- **Catan-Friendly Colors & Optional Names:** Defaults to Red, Blue, Orange, White, Green, and Brown, with quick color-swapping, optional custom names, and turn-order shuffle.
- **Tap Anywhere to End Turn:** Built-in double-tap protection plus subtle Pause, Undo, Mute, and Reset controls.
- **Overtime Tracking:** Counts into negative overtime (`−0:01`, `−0:02`…) with visual and synthesized audio alerts so the game can finish while showing who went over budget.
- **Offline & Tabletop Ready:** Works offline via Service Worker, keeps your screen awake with the Screen Wake Lock API, and saves active games to `localStorage`.

## Install on Your Phone or Tablet
1. Open https://b-rob32.github.io/board-game-timer/ in Safari (iOS) or Chrome (Android).
2. **iOS:** Tap the **Share** button → **Add to Home Screen**.
3. **Android:** Tap the browser menu (`⋮`) → **Install app** / **Add to Home screen**.
