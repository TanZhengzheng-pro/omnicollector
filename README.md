<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/drive/1InUbzsSMkOsyMz0zm_B6BvPFePhq2VY3

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `VITE_BIGMODEL_API_KEY` in [.env.local](.env.local) to your BigModel API key
3. Run the app:
   `npm run dev`

## Local Personal Use (Windows, double-click)

For daily local use, you can start/stop with scripts in project root:

1. Double-click `start-local.cmd`
   - Auto-starts `ollama serve` if not running
   - Auto-installs npm dependencies on first run
   - Starts app at `http://127.0.0.1:3000`
   - Opens browser automatically

2. Double-click `stop-local.cmd`
   - Stops app process started by script
   - Stops Ollama only if it was started by `start-local.cmd`

If start fails, check `vite-dev.err.log` in project root.

If `.cmd` is associated with a text editor on your system, double-click `start-local.vbs` / `stop-local.vbs` instead.
