Feature: Settle hands an item back to the agent
  With a process profile on, settling a backlog item that is with you also
  writes the profile's change that puts it with an agent, such as its
  labels, once the Undo toast closes. A plugin that can't make that change
  still settles the item, and says why it didn't hand it back.

  Scenario: Hand the item back with the settle
    Given I have a backlog item with me under a process profile, whose plugin writes labels
    When I open Settle on the hand-back fixture
    Then the Settle dialog offers "Hand back to the agent", on
    When I press Settle in the Settle dialog
    Then the Undo toast says "Handed back and settled"
    And no hand-back write occurs while Undo is available
    When the Undo toast closes on its own
    Then the source was asked to add "ready-for-agent" and remove "ready-for-human"

  Scenario: A plugin that can't write labels still settles
    Given I have a backlog item with me under a process profile, whose plugin doesn't write labels
    When I open Settle on the hand-back fixture
    Then the Settle dialog says "Not handed back: Fixture source can't write labels."
    When I press Settle in the Settle dialog
    Then the Undo toast says "Backlog item settled"
    And the hand-back fixture item is settled
