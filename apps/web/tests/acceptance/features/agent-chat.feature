Feature: The agent panel's chat about the timesheet
  The agent panel chats with the agent Settings › Agents picks, about the
  user's timesheet. A message carries the entries selected on the page and
  the week it shows. A write comes back as a receipt of the entries it
  changed, with one Undo. It works with MCP off.

  Scenario: I rename the selected entries from the chat, and undo it
    Given I have a week of saved entries
    And MCP is off and Claude Code is picked for the chat
    When I open Monday's Day list
    And I click the "Login form" entry
    And I Cmd-click the "API" entry
    And I open the agent panel with Ctrl+J
    Then the composer carries "2 selected" and "Week of Oct 5"
    When I ask the agent "Call these Daily standup"
    Then the chat's message names the 2 selected entries and the week of 2026-10-05
    When the agent renames them to "Daily standup"
    Then the chat shows the receipt "Edited 2 entries" with 2 changed notes
    And the Day list shows "Daily standup" 2 times
    When I undo the receipt
    Then the receipt says "Undone"
    And the Day list shows "Login form" 1 times

  Scenario: I paste a calendar screenshot and the agent adds the week's entries
    Given I have a week of saved entries
    And MCP is off and Claude Code is picked for the chat
    When I open Monday's Day list
    And I open the agent panel with Ctrl+J
    And I paste a screenshot into the composer
    And I choose "Fill the week from this" in the composer
    And I send the message
    Then the chat's message carries 1 PNG image and asks to fill the week of Oct 5
    When the agent adds "Planning" and "Retro" on Monday
    Then the chat shows the receipt "Added 2 entries" with 2 rows
    And the Day list shows "Planning" 1 times

  Scenario: I go back from a chat to the week
    Given I have a week of saved entries
    And MCP is off and Claude Code is picked for the chat
    When I open Monday's Day list
    And I open the agent panel with Ctrl+J
    And I ask the agent "Fill my week"
    Then the chat shows my message "Fill my week"
    When I go back to the week from the chat
    Then the agent panel shows the week's home
