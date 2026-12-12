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

  Scenario: With no profile on, Group: Spec links to the connection's Process section
    When I open the Backlog grouped by spec
    Then the Backlog asks to turn on a process
    And the link "Process for Work" leads to the connection's Process section
