package app.tauri.exomindtimeblockendalert

import org.junit.Assert.assertEquals
import org.junit.Test

class BetaDeadlineDeliveryTest {
  @Test
  fun foregroundPlaybackSuppressesNotificationSoundEvenWithoutNotificationPermission() {
    val calls = mutableListOf<String>()
    deliverDeadlineAlert(
      playForegroundSound = { calls.add("app"); true },
      postNotification = { silent -> calls.add("system:$silent"); false },
    )
    assertEquals(listOf("app", "system:true"), calls)
  }

  @Test
  fun backgroundOrPlaybackFailureLeavesSoundToTheSystem() {
    val calls = mutableListOf<Boolean>()
    deliverDeadlineAlert(playForegroundSound = { false }, postNotification = { silent -> calls.add(silent); true })
    assertEquals(listOf(false), calls)
  }
}
