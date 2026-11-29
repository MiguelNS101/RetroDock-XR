import * as xb from 'xrblocks';
import { ConsoleStation } from './station/ConsoleStation.ts';
import { DesktopLandingOverlay } from './ui/DesktopLandingOverlay.ts';

document.addEventListener('DOMContentLoaded', async () => {
  // Mount the 2D Desktop Landing & PC Host Streamer Hub immediately
  // (strictly outside WebXR; hides on sessionstart and reappears on sessionend)
  const landingOverlay = new DesktopLandingOverlay();
  landingOverlay.mount();

  const options = new xb.Options();
  options.setAppTitle('RetroDock XR');
  options.setAppDescription(
    'Interactive Mixed Reality retro gaming console station with magnetic cartridges, tactile controls, and morphing CRT display.',
  );

  // Enable Passthrough <-> Dark Void XR background transitions (starts in AR Passthrough by default)
  options.enableXRTransitions();

  // Enable WebXR hand tracking (pinch to grab, index poke for buttons) + reticles
  options.enableHands();
  options.hands.visualization = true;
  options.enableReticles();

  // Enable WebXR plane detection (tables/walls/floor) for rigid-body cartridge collisions
  options.world.enablePlaneDetection();
  options.world.planes.showDebugVisualizations = false;

  xb.add(new ConsoleStation());
  await xb.init(options);

  // Wire WebXR sessionstart/sessionend listeners and delegate Enter XR CTA
  landingOverlay.attachToXRBlocks();
});
