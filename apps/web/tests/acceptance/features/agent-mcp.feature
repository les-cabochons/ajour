Feature: Agents through MCP
  Scenario: Add an agent client and see its token once
    Given MCP is on with no clients
    When I open Settings MCP
    And I add the agent client "Claude Code on this Mac"
    Then I see its token and the command for Claude Code
    When I reload the page
    Then the client "Claude Code on this Mac" is listed without its token

  Scenario: An agent starts an entry
    Given MCP is on and "Claude Code" starts an entry on "Acme" "Build"
    When I open the app
    Then an entry is running on "Acme" "Build"
    And a toast reads "Claude Code: Started an entry"
    And the bridge received a successful result

  Scenario: An agent's comment goes to the tracker at once, with no Undo
    Given MCP is on and "Claude Code" comments "Fixed in 1.2" on a synced item whose connection allows "readWrite"
    When I open the app
    Then the source received the comment "Fixed in 1.2"
    And the bridge received the posted comment
    And no Undo toast showed

  Scenario: An agent's title edit goes to the tracker at once, with no Undo
    Given MCP is on and "Claude Code" renames a synced item to "Login works on mobile"
    When I open the app
    Then the source was asked to rename the item to "Login works on mobile"
    And the bridge received the title "Login works on mobile", written to the tracker
    And no Undo toast showed

  Scenario: An agent puts a spec's item with you, and its reason goes to the tracker at once
    Given MCP is on and "Claude Code" puts the spec's item "Export one invoice" with you, asking "Which paper sizes?"
    When I open the Backlog grouped by spec
    Then the source was asked to add the label "ready-for-human" to the item
    And the tracker received the comment "Needs you: Which paper sizes?"
    And the bridge received the item with you, written to the tracker with the comment
    And "Export one invoice" is with "You"
    And no Undo toast showed

  Scenario: An agent can't read comments the user didn't allow
    Given MCP is on and "Claude Code" reads the comments of a synced item whose connection allows "none"
    When I open the app
    Then the bridge received a refusal naming the "Work" connection

  Scenario: The indicator stays hidden while MCP is off and no agent is picked
    Given MCP is off
    When I open the app
    Then the agent indicator is absent

  Scenario: An agent asks a question and I answer it
    Given MCP is on and "Claude Code" asks "Which project gets the 2 hours?" with choices "Acme" and "Globex"
    When I open the app
    Then the agent indicator reads "Needs input"
    And a toast reads "Claude Code asks: Which project gets the 2 hours?"
    When I open the agent panel and choose "Acme"
    Then the answer "Acme" is sent for that question
    And the question toast is gone

  Scenario: I follow sessions beside the page and answer a question
    Given MCP is on and "Claude Code" runs "Fill Workday" asking "Which project gets the 2 hours?" and "Check Jira" saying "Found 3 tickets"
    When I open the app
    And I open the agent panel
    Then the session "Fill Workday" reads "Claude Code · Working · 1 h 30 min left"
    And the session "Fill Workday" shows "Reading the week"
    And the session "Check Jira" shows "Found 3 tickets"
    And the page stays usable beside the panel
    When I choose "Globex" in the panel
    Then the answer "Globex" is sent for that question

  Scenario: I dismiss a stalled session
    Given MCP is on and "Claude Code" has a stalled session "Fill Workday"
    When I open the app
    And I open the agent panel
    And I dismiss the session
    Then the dismissal is sent for the session "Fill Workday"
    And the session "Fill Workday" can no longer be dismissed

  Scenario: The panel opens as an overlay in a narrow window
    Given MCP is on and "Claude Code" asks "Which project gets the 2 hours?" with choices "Acme" and "Globex"
    When I open the app on a narrow screen
    Then the agent indicator sits on the navigation toggle's row
    When I open the agent panel
    Then the agent panel is an overlay

  Scenario Outline: The bottom row fits a <width>-pixel phone
    Given MCP is on with no clients
    When I open the app on a <width>-pixel phone
    Then the navigation toggle and the agent indicator fit the window side by side
    And every section in the navigation toggle shows its whole name

    Examples:
      | width |
      | 390   |
      | 360   |
      | 320   |

  Scenario: The bottom row fits a 360-pixel phone while an agent asks
    Given MCP is on and "Claude Code" asks "Which project gets the 2 hours?" with choices "Acme" and "Globex"
    When I open the app on a 360-pixel phone
    Then the navigation toggle and the agent indicator fit the window side by side

  Scenario: The narrow view keeps the page inside the window under the back bar
    Given MCP is on with no clients
    When I open Settings MCP on a narrow screen
    Then the page content ends within the window
