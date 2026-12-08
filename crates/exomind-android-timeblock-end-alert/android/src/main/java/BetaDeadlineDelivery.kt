package app.tauri.exomindtimeblockendalert

/** One delivery chooses the sound source. A successful app cue can still leave
 * a silent notification for handoff, but does not require notification permission. */
internal fun deliverDeadlineAlert(
  playForegroundSound: () -> Boolean,
  postNotification: (silent: Boolean) -> Boolean,
): Boolean {
  val appSoundStarted = playForegroundSound()
  val notificationPosted = postNotification(appSoundStarted)
  return appSoundStarted || notificationPosted
}
