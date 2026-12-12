Feature: Managed projects from a project source

  Scenario: The example project source links a local project by its code, which keeps its name, and Sync now picks up a rename
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And the example project source is connected
    When I sync the example project source now
    Then Settings says "Planner · 1 linked · 1 added · 1 archived"
    And the project I had is now "Acme - Support", from the source project "ACME-SUP"
    When the source renames "ACME-SUP" to "Acme - Support 2027"
    And I sync the example project source now
    Then the project I had is now "Acme - Support 2027", from the source project "ACME-SUP"
    When I open the Projects workspace
    Then the Projects list shows "Support (mine)"
    And the Projects list doesn't show "Globex - Internal"

  Scenario: A managed project's card names its source and locks what the source sets
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And the example project source is connected
    When I sync the example project source now
    And I open project "Support (mine)"
    Then the title says "From Example planner"
    And at 390px the title is whole and the "From Example planner" mark is cut first
    And the Full name, Code and Client rows are locked by "Example planner"
    And the link "Open in Example planner" opens "https://planner.example/projects/ACME-SUP"
    When I open the Projects workspace
    Then the Projects list marks "Support (mine)" as from "Example planner"

  Scenario: The task menu and the project page highlight the managed project's tasks assigned to me
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And it has my own task "Ad hoc support"
    And the example project source is connected
    When I sync the example project source now
    And I open today's time workspace
    And I open the new time-entry project and task picker
    And I open "[ACME-SUP] Support (mine)" in the task menu
    Then the task menu's "Tasks" section lists "Ticket #101 - Login, Ad hoc support, Ticket #102 - Export"
    And only "Ticket #101 - Login" carries the "Assigned to you" icon in the task menu, with that hover text
    And no task says "Assigned to you" or "Not assigned" in the task menu
    When I open the project "Support (mine)"
    Then only "Ticket #101 - Login" carries the "Assigned to you" icon in the project's task list, with that hover text

  Scenario: A complete managed project shows its dates and when it ended, and the sidebar filters by client
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And "Support (mine)" has the backlog item "Fix the login", beside "Loose note" in no project
    And the example project source is connected
    When I sync the example project source now
    And I open the archived project "Globex - Internal"
    Then the Dates row says "Feb 2 – Oct 31, 2025", locked by "Example planner"
    And the card says "Ended on Oct 31, 2025"
    And the card has no Client row
    When I filter the sidebar to the client "Acme inc."
    Then the sidebar lists only "Fix the login"
    When I reload the app
    Then the sidebar lists only "Fix the login"
    When I filter the sidebar to all projects
    Then the sidebar lists "Loose note"

  Scenario: Merge into… moves a local task's entries to a source task, under its name
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And its task "Login fixes" has an entry "Fixed the redirect"
    And the example project source is connected
    When I sync the example project source now
    And I open the project "Support (mine)"
    And I merge the task "Login fixes" into "Ticket #101 - Login"
    Then the toast says "1 entry moved to Ticket #101 - Login"
    And the project's entries show "Fixed the redirect" under "Ticket #101 - Login"
    And the task "Login fixes" is archived

  Scenario: Ajour suggests merging a local task with a close name, until I say it is not the same
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And its task "Ticket 101 - Login" has an entry "Fixed the redirect"
    And the example project source is connected
    When I sync the example project source now
    And I open the project "Support (mine)"
    Then a merge suggestion says "Looks like “Ticket #101 - Login” from Example planner."
    When I answer "Not the same" on the suggestion
    Then no merge suggestion shows
    When I reload the page
    Then no merge suggestion shows

  Scenario: The project's budget and the task rows count what the source can't have yet, a task adds my adjustment, and the hours note finds an hour it lacks after a commit
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And I logged 2 hours on its task "Ticket #101 - Login" on 2026-11-02
    And the example project source is connected
    When I sync the example project source now
    And I open project "Support (mine)"
    Then the project's budget reads "33:30" used and "6:30" left
    And Budget used counts "2:00" "Not counted yet"
    And the task "Ticket #101 - Login" reads "7:45 of 8:00"
    When I open the task row "Ticket #101 - Login"
    Then the task editor says "Example planner counts 5:45 for everyone · Not counted yet 2:00"
    When I type "0:30" in the task's adjustment
    And I press "Save" in the task editor
    Then the task "Ticket #101 - Login" reads "8:15 of 8:00"
    When I open the Commit page for the week of 2026-11-02
    And I press "Mark as committed"
    And the source counts the commit, but only 1 hour of it for me
    And I sync the example project source now
    And I open project "Support (mine)"
    Then the project's budget reads "33:30" used and "6:30" left
    And Budget used counts "0:00" "Not counted yet"
    And the task "Ticket #101 - Login" reads "8:15 of 8:00"
    And the note on my hours says "Example planner has 1h for you. You committed 2h before"
    When I press "See the 1h"
    Then the committed entries show "Ticket #101 - Login" with "You 2:00"

  Scenario: A managed project's budget keeps its source's format, and my own hours and adjustment count in its figures until I revert
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And I logged 2 hours on its task "Ticket #101 - Login" on 2026-11-02
    And the example project source is connected
    When I sync the example project source now
    And I open project "Support (mine)"
    Then the Budget row says "Fixed cost", locked by "Example planner"
    And the project's "Fixed cost" figure reads "40:00"
    And the project's budget reads "33:30" used and "6:30" left
    When I type "50" in the project's "Total" row
    And I type "-1" in the project's "Adjustment" row
    Then the project's "Fixed cost" figure reads "50:00"
    And the project's budget reads "32:30" used and "17:30" left
    And Budget used counts "−1:00" "Adjustment"
    When I press "Changed here. Example planner has 40h. Revert to it."
    Then the project's "Fixed cost" figure reads "40:00"
    And the project's budget reads "32:30" used and "7:30" left

  Scenario: A managed task's budget can be my own until I revert it to the source's
    Given I have a local project "Support (mine)" with the code "ACME-SUP"
    And the example project source is connected
    When I sync the example project source now
    And I open project "Support (mine)"
    Then the task "Ticket #101 - Login" reads "5:45 of 8:00"
    When I open the task row "Ticket #101 - Login"
    And I type "12" in the task's budget
    And I press "Save" in the task editor
    Then the task "Ticket #101 - Login" reads "5:45 of 12:00"
    When I sync the example project source now
    And I open project "Support (mine)"
    Then the task "Ticket #101 - Login" reads "5:45 of 12:00"
    When I open the task row "Ticket #101 - Login"
    And I press "Changed here. Example planner has 8h. Revert to it." in the task editor
    And I press "Save" in the task editor
    Then the task "Ticket #101 - Login" reads "5:45 of 8:00"
