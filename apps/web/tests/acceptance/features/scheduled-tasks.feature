Feature: Scheduled tasks
  Settings › Scheduled tasks, in the desktop app, lists the prompts Ajour
  sends to the agent at a time of day. A task is added from the keyboard,
  Run now starts it as a chat in the agent panel, and the row opens that
  chat. The page fits a phone.

  Background:
    Given I have no saved Ajour workspace
    And the desktop app keeps my scheduled tasks

  Scenario Outline: I add a scheduled task, run it now and open its chat at <width> pixels wide
    When I open Settings › Scheduled tasks at <width> pixels wide
    And I add the scheduled task "Daily commits" at "9:30" with the prompt "Turn today's commits into entries." using only the keyboard
    Then the list shows "Daily commits" as "Weekdays at 9:30"
    When I run "Daily commits" now
    Then the agent was asked "Turn today's commits into entries."
    And the "Daily commits" row says its last run is "Running…"
    When I open the chat of "Daily commits"
    Then the agent panel shows the chat of "Daily commits"
    And nothing scrolls sideways

    Examples:
      | width |
      | 320   |
      | 1280  |

  Scenario Outline: I pick a scheduled task's time from the list at <width> pixels wide
    When I open Settings › Scheduled tasks at <width> pixels wide
    And I add the scheduled task "Daily commits" with the prompt "Turn today's commits into entries." picking "19:00" from the time list
    Then the list shows "Daily commits" as "Weekdays at 19:00"
    And nothing scrolls sideways

    Examples:
      | width |
      | 320   |
      | 1280  |

  Scenario: A time that isn't a time is refused beside its field
    When I open Settings › Scheduled tasks at 1280 pixels wide
    And I add the scheduled task "Daily commits" at "25:00" with the prompt "Turn today's commits into entries." using only the keyboard
    Then the time field says "A time is HH:mm, from 00:00 to 23:59."
    And the time field has focus
