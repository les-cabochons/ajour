Feature: Time entries sync through a time sync plugin

  Scenario: Time entries starts off, and stays off when the plugin refuses the connection's token
    Given the example planner is connected, and refuses a token that can only read for time entries
    When I open the example planner's settings
    Then the example planner's Time entries switch is off
    When I turn on time entries for the example planner
    Then Settings says "Planner: Time entries need a token that can write. This one can only read."
    And the example planner's Time entries switch is off

  Scenario: An entry added, edited and deleted on a managed project reaches the planner within seconds
    Given the example planner manages "Acme - Support", with Time entries on
    When I log "1:30" on "Ticket #101 - Login" today
    Then the planner holds 90 minutes on "Ticket #101 - Login" today
    When I change today's "Ticket #101 - Login" entry to "2:00" hours
    Then the planner holds 120 minutes on "Ticket #101 - Login" today
    When I open the example planner's settings
    Then Settings says "Time entries · 1 sent"
    When I delete today's "Ticket #101 - Login" entry
    Then the planner holds no entry

  Scenario: A failed round shows the connection's toast, and the change goes through on the next round
    Given the example planner manages "Acme - Support", with Time entries on
    And the planner fails the next round that brings a change with "The planner is down."
    When I log "1:30" on "Ticket #101 - Login" today
    Then an error toast "Planner sync failed" says "The planner is down."
    And the planner holds 90 minutes on "Ticket #101 - Login" today

  Scenario: The running entry shows there as running, and a switch and Stop follow within seconds
    Given the example planner manages "Acme - Support", with Time entries on
    When I start an entry on "Ticket #101 - Login"
    And 2 minutes pass
    Then the planner shows "Ticket #101 - Login" running for 2 minutes
    When I switch to "Ticket #102 - Export"
    Then the planner shows "Ticket #101 - Login" stopped at 2 minutes, as the entry it showed running
    And the planner shows "Ticket #102 - Export" running
    When 3 minutes pass
    And I stop the running entry
    Then the planner shows "Ticket #102 - Export" stopped at 3 minutes, as the entry it showed running

  Scenario: A Start reaches the planner within seconds, and a Stop under 30 seconds takes it back
    Given the example planner manages "Acme - Support", with Time entries on
    When I start an entry on "Ticket #101 - Login"
    Then the planner shows "Ticket #101 - Login" running
    When I stop the running entry
    Then the planner holds no entry

  Scenario: A timer stopped in another tool stops in Ajour within seconds, without waiting for a minute
    Given the example planner manages "Acme - Support", with Time entries on
    When I start an entry on "Ticket #101 - Login"
    And 2 minutes pass
    Then the planner shows "Ticket #101 - Login" running for 2 minutes
    When another tool stops the timer in the planner
    Then no entry runs in Ajour within seconds
    And today's "Ticket #101 - Login" entry shows "0:02"

  Scenario: Checks that find nothing changed in the planner write nothing in Ajour
    Given the example planner manages "Acme - Support", with Time entries on
    When I log "1:30" on "Ticket #101 - Login" today
    Then the planner holds 90 minutes on "Ticket #101 - Login" today
    When the planner answers 2 checks unchanged
    Then Ajour's saved state did not change during those checks

  Scenario: A timer started in another tool becomes the running entry, and the previous one is saved
    Given the example planner manages "Acme - Support", with Time entries on
    When I start an entry on "Ticket #101 - Login"
    And 2 minutes pass
    Then the planner shows "Ticket #101 - Login" running for 2 minutes
    When another tool starts a timer on "Ticket #102 - Export" in the planner
    And a minute passes
    Then the running entry is on "Ticket #102 - Export"
    And today's "Ticket #101 - Login" entry shows "0:02"
    And the planner shows "Ticket #101 - Login" stopped at 2 minutes, as the entry it showed running
    And the planner shows "Ticket #102 - Export" running
    When a minute passes
    Then the running entry is on "Ticket #102 - Export"
    And the planner shows "Ticket #102 - Export" running

  Scenario: An entry logged in another tool shows in the Day view, and follows its edit and delete there
    Given the example planner manages "Acme - Support", with Time entries on
    And another tool logged 45 minutes on "Ticket #101 - Login" today in the planner
    When I open today in the Day view
    And a minute passes
    Then today's "Ticket #101 - Login" entry shows "0:45"
    When another tool changes that entry in the planner to 60 minutes
    And a minute passes
    Then today's "Ticket #101 - Login" entry shows "1:00"
    When another tool deletes that entry in the planner
    And a minute passes
    Then the Day view shows no "Ticket #101 - Login" entry

  Scenario: Another Ajour's entry and timer show here, as they do on the other machine
    Given the example planner manages "Acme - Support", with Time entries on
    And another Ajour logged 45 minutes on "Ticket #101 - Login" today in the planner
    When I open today in the Day view
    And a minute passes
    Then today's "Ticket #101 - Login" entry shows "0:45"
    When another Ajour starts a timer on "Ticket #102 - Export" in the planner
    And a minute passes
    Then the running entry is on "Ticket #102 - Export"
    When another Ajour stops its timer in the planner at 2 minutes
    Then no entry runs in Ajour within seconds
    And today's "Ticket #102 - Export" entry shows "0:02"

  Scenario: An entry logged in another tool on a project the connection doesn't manage waits in Sync review
    Given the example planner manages "Acme - Support", with Time entries on
    And another tool logged 30 minutes on "Design review" of project "GLOBEX-INT" today in the planner
    When I open Sync review
    And a minute passes
    Then Sync review holds "Design review" on "GLOBEX-INT" for "0:30", because "The connection doesn't manage this project."

  Scenario: An edit made in another tool to a submitted week is put back
    Given the example planner manages "Acme - Support", with Time entries on
    When I log "1:30" on "Ticket #101 - Login" today
    Then the planner holds 90 minutes on "Ticket #101 - Login" today
    When I open this week's Commit page
    And I press "Mark as committed"
    And I press "Submit week"
    And I press "Submit anyway"
    Then the Commit page shows the week is submitted
    When another tool changes the planner's "Ticket #101 - Login" entry to 60 minutes
    And a minute passes
    Then the planner holds 90 minutes on "Ticket #101 - Login" today
    When I open the example planner's settings
    Then Settings says "Time entries · 1 put back"

  Scenario: An entry on a local project with a time sync target reaches the planner as the target task, and stays on its project
    Given the example planner manages "Acme - Support", with Time entries on
    And I have a local project "Home lab" with a task "Tinkering"
    When I open the "home" project page
    Then the project's "Time entries to Example planner" row says "Don't send"
    When I pick "Acme - Support · Ticket #101 - Login" for the project's "Time entries to Example planner" row
    Then a toast says "Time entries go to Acme - Support · Ticket #101 - Login" with Undo
    When I log "1:30" on "Tinkering" today
    Then the planner holds 90 minutes on "Ticket #101 - Login" today
    And today's "Tinkering" entry is on "Home lab"

  Scenario: A task's override sends its time to another task of the planner, and the project's other tasks follow the project
    Given the example planner manages "Acme - Support", with Time entries on
    And I have a local project "Home lab" with a task "Tinkering"
    And the local project also has a task "Writing"
    When I open the "home" project page
    And I pick "Acme - Support · Ticket #101 - Login" for the project's "Time entries to Example planner" row
    And I edit the task "Writing"
    Then the task's "Time entries to Example planner" field says "Same as project (Acme - Support · Ticket #101 - Login)"
    When I pick "Acme - Support · Ticket #102 - Export" for the task's "Time entries to Example planner" field and save
    And I log "1:30" on "Writing" today
    And I log "0:45" on "Tinkering" today
    Then the planner holds 90 minutes on "Ticket #102 - Export" and 45 minutes on "Ticket #101 - Login" today
    And today's "Writing" entry is on "Home lab"

  Scenario: With Send notes on, a note reaches the planner as its description, and a description written there comes back as the note
    Given the example planner manages "Acme - Support", with Time entries on
    When I open the example planner's settings
    Then the example planner's Time entries switch says notes follow the Send notes switch
    When I turn on Send notes for the planner's connection
    And I log "1:30" on "Ticket #101 - Login" today with the note "Fixed the redirect"
    Then the planner holds the description "Fixed the redirect" on "Ticket #101 - Login" today
    When another tool changes the description of the planner's "Ticket #101 - Login" entry to "Redirect, as reviewed"
    And I open today in the Day view
    And a minute passes
    Then today's "Ticket #101 - Login" entry shows "Redirect, as reviewed"
