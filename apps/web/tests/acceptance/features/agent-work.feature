Feature: Agent work in Backlog
  A process profile, turned on per connection, reads specs out of synced items. Group: Spec shows each spec as a collapsible header over its items, with the items outside every spec last. The With column says who has each item in a spec, and parents and spec headers count the items that need you.

  Background:
    Given I have a spec tree synced from a plugin that ships process profiles

  Scenario: Group: Spec shows spec headers, the Map label and No spec last
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    When I open the Backlog grouped by spec
    Then the spec "Invoice export to PDF" heads "Export one invoice" with "Pick the paper size" below it
    And the spec "Agent work in Backlog" shows the label "Map"
    And "No spec" is the last group and holds "Fix the login typo"
    When I fold the spec "Invoice export to PDF"
    Then the spec "Invoice export to PDF" shows no rows

  Scenario: The With column and "n need you"
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    When I open the Backlog grouped by spec
    Then "Pick the paper size" is with "You"
    And "Export one invoice" is with "—"
    And "Fix the login typo" has no With
    And the row "Export one invoice" shows "1 needs you"
    And the header of the spec "Invoice export to PDF" shows "1 needs you"

  Scenario: Backlog grouped by state lists only my work, and Group: Spec the spec's whole tree
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the tracker knows me as "Alex" and assigns every item to "Kai" but "Fix the login typo"
    When I open the Backlog grouped by state
    Then the Backlog lists "Pick the paper size, Fix the login typo"
    When I open the Backlog grouped by spec
    Then the spec "Invoice export to PDF" heads "Export one invoice" with "Pick the paper size" below it

  Scenario: The archive lists everyone's archived items, mine or not
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the tracker knows me as "Alex" and assigns every item to "Kai" but "Fix the login typo"
    And "Export one invoice" left the sync and is archived
    When I open the Backlog's archive grouped by state
    Then the Backlog lists "Export one invoice"

  Scenario: With no profile on, Group: Spec links to the connection's Process section
    When I open the Backlog grouped by spec
    Then the Backlog asks to turn on a process
    And the link "Process for Work" leads to the connection's Process section

  Scenario: Under a spec, an item moves with its subitems, and the drop line shows where they land
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the spec "Invoice export to PDF" also holds "Email the invoice" with "Attach the PDF" below it
    When I open the Backlog grouped by spec
    And I drag the spec row "Export one invoice" below "Email the invoice" without dropping
    Then the drop line shows after "Attach the PDF"
    When I drop the dragged row
    Then the spec "Invoice export to PDF" lists "Email the invoice, Attach the PDF, Export one invoice, Pick the paper size"
    When I drag the spec row "Export one invoice" into the spec "Agent work in Backlog" without dropping
    Then no group takes the dragged row

  Scenario: A spec header shows its source state beside its Spec progress, and moves a spec that disagrees in one click
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the profiles count Open as not started and Closed as done
    And the workflow maps Open to "To do" and Closed to "Done"
    And "Which surfaces show specs" is Closed in the source
    When I open the Backlog grouped by spec
    Then the spec "Invoice export to PDF" reads "Open in Example" and "Not started 0 of 1"
    And the spec "Agent work in Backlog" reads "Open in Example" and "Done 1 of 1"
    When I move the spec "Agent work in Backlog" to "Closed" from its hint
    Then the spec "Agent work in Backlog" is closed in "Done"
    And the spec "Agent work in Backlog" waits to write "Closed" to the source
    And the list has no group "Agent work in Backlog"
    When I undo with the toast button
    Then the spec "Agent work in Backlog" reads "Open in Example" and "Done 1 of 1"
    And the spec "Agent work in Backlog" is open in "To do"

  Scenario: A spec's items follow their blocking order, and the spec's page lists them as Start, Then and Last
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the spec "Invoice export to PDF" also holds "Email the invoice", which "Export one invoice" blocks
    When I open the Backlog grouped by spec
    Then the spec "Invoice export to PDF" lists "Export one invoice, Pick the paper size, Email the invoice"
    When I open the page of the spec "Invoice export to PDF"
    Then the page leads with "Spec progress · Not started" over "0 of 2"
    When I open the spec's Items tab
    Then the Items tab lists "Export one invoice, Pick the paper size" under "Start"
    And the Items tab lists "Email the invoice" under "Last", waiting on "Export one invoice"

  Scenario: The sidebar's Needs you lists what is with me, and its heading filters Backlog to With: You with each reason
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the profiles mark reasons with "Needs you:" and count "In review" as a review
    And "Export one invoice" is with me too, In review
    And "Pick the paper size" has waited 1 day
    And "Export one invoice" has waited 2 days
    And the tracker's newest comment on "Pick the paper size" reads "Needs you: A4 or Letter?"
    And Backlog is saved as a board with subitems hidden
    When I open the Time page
    Then the sidebar's Needs you lists "Export one invoice" waiting "2d", then "Pick the paper size"
    When I press "ArrowDown" on the sidebar's Needs you row "Export one invoice"
    Then the sidebar's Needs you row "Pick the paper size" has focus
    When I press "Shift+Enter" on the sidebar's Needs you row "Pick the paper size"
    Then the page of "Export one invoice" opens
    When I click the sidebar's Needs you heading
    Then the Backlog filters to With: You
    And Backlog shows a list with its subitems
    And the Backlog lists "Export one invoice, Pick the paper size"
    And the row "Pick the paper size" says "A4 or Letter? · 1d" on its second line
    And the row "Export one invoice" says "Review · 2d" on its second line
    And the sidebar's Needs you chevron says "Collapse Needs you" on hover
    When "Pick the paper size" goes back to the agent in another window
    Then the sidebar's Needs you lists only "Export one invoice"
    And the Backlog lists "Export one invoice"
    When the window is 375px wide
    Then the row "Export one invoice" shows its title over "Review · 2d"

  Scenario: A spec's page shows what in it needs me, and since when, with the sidebar hidden
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And the profiles mark reasons with "Needs you:" and count "In review" as a review
    And the tracker's newest comment on "Pick the paper size" reads "Needs you: A4 or Letter?"
    And the app sidebar starts hidden
    And Ajour runs no handoffs
    When I open the Backlog grouped by spec
    And I open the page of the spec "Invoice export to PDF"
    Then the spec's Needs you card lists "Pick the paper size" with "A4 or Letter?"
    And the spec's Needs you card says "Pick the paper size" has waited "Just now"

  Scenario: A spec whose thread waits on me is in Needs you with the thread's question, and its page lists the thread under Agents
    Given the connection turns on the Wayfinder and Matt Pocock skills profiles
    And a thread on the spec "Invoice export to PDF" waits on me, asking "Split the export by customer?"
    And a thread works on "Export one invoice"
    When I open the Backlog grouped by spec
    And I open the page of the spec "Invoice export to PDF"
    Then the spec's Agents card lists "Invoice export to PDF" with "t3 · Needs you", then "Export one invoice" with "t3 · Working"
    When I click the sidebar's Needs you heading
    Then the row "Invoice export to PDF" says "Split the export by customer? · Just now" on its second line

  Scenario: An agent puts an item with you at once, and the peek's Activity marks the assignment "via Ajour MCP"
    Given the connection turns on the Azure DevOps "Feature → PBI → Task" profile, with "Invoice export to PDF" a Feature and "Export one invoice" tagged "ready-for-agent"
    And its plugin's activity shows my assignment to "Alex" when it happens
    And MCP is on and "Claude Code" puts the spec's item "Export one invoice" with you, asking "Which paper sizes?"
    When I open the Backlog grouped by spec
    Then the source was asked to tag the item "ready-for-human" and assign it to me
    And the tracker received the comment "Needs you: Which paper sizes?"
    And the bridge received the item with you, written to the tracker with the comment
    And "Export one invoice" is with "You"
    And no Undo toast showed
    When I peek at "Export one invoice"
    Then the peek's Activity shows the assignment to "Alex" by "Claude Code via Ajour MCP"

  Scenario: Reply and hand back answers the agent from a row, and the item leaves Needs you
    Given the connection's Matt Pocock skills profile hands items back to the agent
    And the tracker's newest comment on "Pick the paper size" reads "Needs you: A4 or Letter?"
    When I open the Backlog grouped by spec
    And I choose "Reply and hand back…" in the menu of "Pick the paper size"
    Then the peek's Needs you asks "A4 or Letter?" and says the hand-back "Adds ready-for-agent and removes ready-for-human"
    When I type the reply "Use A4." and press Reply and hand back
    Then the Undo toast says "Replied and handed back"
    And the peek shows no Needs you, and "Pick the paper size" is settled
    And the sidebar shows no Needs you
    And nothing reached the tracker while Undo is available
    When the Undo toast closes on its own
    Then the tracker received the comment "Use A4.", then was asked to add "ready-for-agent" and remove "ready-for-human" on "Pick the paper size"

  Scenario: Reply on a sidebar Needs you row opens the peek on the reply
    Given the connection's Matt Pocock skills profile hands items back to the agent
    And the tracker's newest comment on "Pick the paper size" reads "Needs you: A4 or Letter?"
    When I open the Time page
    And I press Reply on the sidebar's Needs you row "Pick the paper size"
    Then the peek's Needs you asks "A4 or Letter?" and says the hand-back "Adds ready-for-agent and removes ready-for-human"

  Scenario: On the item page, the comment editor leaves the reply's draft to Needs you
    Given the connection's Matt Pocock skills profile hands items back to the agent
    And the tracker's newest comment on "Pick the paper size" reads "Needs you: A4 or Letter?"
    When I open the Backlog grouped by spec
    And I open the item page of "Pick the paper size"
    And I type the reply "Use A4." on the item page
    Then the item page's comment editor shows no draft

  Scenario: Undo cancels the reply and the hand-back, and keeps the reply
    Given the connection's Matt Pocock skills profile hands items back to the agent
    When I open the Backlog grouped by spec
    And I peek at "Pick the paper size"
    And I type the reply "Use A4." and press Reply and hand back
    And I press Undo
    Then "Pick the paper size" is with "You"
    And the sidebar's Needs you lists only "Pick the paper size"
    And the peek's reply reads "Use A4."
    When the Undo toast closes on its own
    Then nothing reached the tracker
