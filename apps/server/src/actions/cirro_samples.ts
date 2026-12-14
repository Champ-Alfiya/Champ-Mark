/** Made-up Salesforce Apex for Cirrologix: the examples on the page and the benchmark's answer key.
 *  Fictional objects, fields and addresses only. "facts" = what a good summary must say
 *  (each alternative is a list of words that must all appear); "traps" = words that only appear if the model makes things up. */
type Sample = { id: string; title: string; example: boolean; code: string; requirement?: string; expect?: string[][]; facts: { label: string; any: string[][] }[]; traps: string[] };

const s1 = `trigger OpportunityTrigger on Opportunity (after update) {
    OpportunityHandler.onAfterUpdate(Trigger.new, Trigger.oldMap);
}

public with sharing class OpportunityHandler {
    public static void onAfterUpdate(List<Opportunity> newList, Map<Id, Opportunity> oldMap) {
        List<Project__c> projects = new List<Project__c>();
        List<Account> accountsToUpdate = new List<Account>();
        for (Opportunity opp : newList) {
            Opportunity before = oldMap.get(opp.Id);
            if (opp.StageName == 'Closed Won' && before.StageName != 'Closed Won') {
                // look up the account for each won deal
                Account acc = [SELECT Id, Customer_Since__c FROM Account WHERE Id = :opp.AccountId];
                if (acc.Customer_Since__c == null) {
                    acc.Customer_Since__c = Date.today();
                    accountsToUpdate.add(acc);
                }
                projects.add(new Project__c(
                    Name = opp.Name + ' - Onboarding',
                    Opportunity__c = opp.Id,
                    Budget__c = opp.Amount * 0.1
                ));
            }
        }
        insert projects;
        update accountsToUpdate;
        notifyOwners(projects);
    }

    private static void notifyOwners(List<Project__c> projects) {
        List<Messaging.SingleEmailMessage> mails = new List<Messaging.SingleEmailMessage>();
        for (Project__c p : projects) {
            Messaging.SingleEmailMessage m = new Messaging.SingleEmailMessage();
            m.setTargetObjectId(UserInfo.getUserId());
            m.setSubject('New onboarding project: ' + p.Name);
            m.setPlainTextBody('A deal was won. Please start onboarding.');
            m.setSaveAsActivity(false);
            mails.add(m);
        }
        Messaging.sendEmail(mails);
    }
}`;

const s2 = `global without sharing class LeadCleanupBatch implements Database.Batchable<SObject>, Schedulable {
    global Database.QueryLocator start(Database.BatchableContext bc) {
        return Database.getQueryLocator(
            'SELECT Id FROM Lead WHERE Status = \\'Open - Not Contacted\\' AND CreatedDate < LAST_N_DAYS:180'
        );
    }

    global void execute(Database.BatchableContext bc, List<Lead> scope) {
        try {
            delete scope;
        } catch (Exception e) {}
    }

    global void finish(Database.BatchableContext bc) {
        Cleanup_Log__c log = new Cleanup_Log__c(Run_Date__c = System.now(), Job_Id__c = bc.getJobId());
        insert log;
    }

    global void execute(SchedulableContext sc) {
        Database.executeBatch(new LeadCleanupBatch(), 200);
    }
}`;

const s3 = `public class InvoiceSync {
    @future(callout=true)
    public static void push(Set<Id> invoiceIds) {
        List<Invoice__c> invoices = [SELECT Id, Name, Total__c, Currency__c, Sync_Status__c FROM Invoice__c WHERE Id IN :invoiceIds];
        for (Invoice__c inv : invoices) {
            HttpRequest req = new HttpRequest();
            req.setEndpoint('https://billing.example.com/api/invoices');
            req.setMethod('POST');
            req.setHeader('Content-Type', 'application/json');
            req.setBody(JSON.serialize(new Map<String, Object>{ 'number' => inv.Name, 'total' => inv.Total__c, 'currency' => inv.Currency__c }));
            HttpResponse res = new Http().send(req);
            inv.Sync_Status__c = res.getStatusCode() == 200 ? 'Synced' : 'Failed';
            if (res.getStatusCode() != 200) {
                inv.OwnerId = '005000000000AbCAAA';
            }
        }
        update invoices;
    }
}`;

// a long service class: the important part (deleting contacts) is at the very end, where cut-off summaries miss it
const filler = Array.from({ length: 34 }, (_, k) => `
    public static String formatLabel${k}(String value) {
        if (String.isBlank(value)) {
            return '';
        }
        String cleaned = value.trim().toLowerCase();
        cleaned = cleaned.replace('  ', ' ');
        return cleaned.capitalize() + ' (${k})';
    }`).join("\n");
const s4 = `public with sharing class ContactHygieneService {
    // Helpers used by list views and reports.
${filler}

    public static Integer countActive(List<Contact> contacts) {
        Integer n = 0;
        for (Contact c : contacts) {
            if (c.Active__c) n++;
        }
        return n;
    }

    public static void purgeOptOuts() {
        List<Contact> optedOut = [SELECT Id FROM Contact WHERE Do_Not_Contact__c = true AND LastActivityDate < LAST_N_YEARS:2];
        delete optedOut;
    }
}`;

const s5 = `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sqlite3.h>

#define MAX_LINE 512

typedef struct {
    char name[64];
    char email[64];
    char city[32];
} Customer;

static int valid_email(const char *e) {
    return strchr(e, '@') != NULL;
}

static void save_customer(sqlite3 *db, Customer *c) {
    char sql[512];
    sprintf(sql, "INSERT INTO customers (name, email, city) VALUES ('%s', '%s', '%s');", c->name, c->email, c->city);
    sqlite3_exec(db, sql, NULL, NULL, NULL);
}

int main(int argc, char **argv) {
    if (argc < 2) {
        printf("usage: import <file.csv>\\n");
        return 1;
    }
    FILE *f = fopen(argv[1], "r");
    sqlite3 *db;
    sqlite3_open("crm.db", &db);
    char line[MAX_LINE];
    int imported = 0;
    fgets(line, MAX_LINE, f);   /* skip header */
    while (fgets(line, MAX_LINE, f)) {
        Customer *c = malloc(sizeof(Customer));
        strcpy(c->name, strtok(line, ","));
        strcpy(c->email, strtok(NULL, ","));
        strcpy(c->city, strtok(NULL, ",\\n"));
        if (!valid_email(c->email)) continue;
        save_customer(db, c);
        imported++;
    }
    fclose(f);
    remove(argv[1]);
    printf("imported %d customers\\n", imported);
    sqlite3_close(db);
    return 0;
}`;

const s6 = `import csv
import datetime
import requests

API = "https://mail.example.com/v1/send"

def overdue_invoices(path):
    today = datetime.date.today()
    with open(path) as f:
        for row in csv.DictReader(f):
            due = datetime.date.fromisoformat(row["due_date"])
            if (today - due).days > 30 and row["status"] != "paid":
                yield row

def send_reminder(inv):
    body = f"Dear {inv['customer']}, invoice {inv['number']} for {inv['amount']} is overdue."
    try:
        requests.post(API, json={"to": inv["email"], "subject": "Payment reminder", "text": body}, timeout=10)
    except Exception:
        pass

def main():
    sent = 0
    for inv in overdue_invoices("invoices.csv"):
        send_reminder(inv)
        sent += 1
    with open("reminders.log", "a") as log:
        log.write(f"{datetime.datetime.now()} sent {sent} reminders\\n")

if __name__ == "__main__":
    main()`;

export const SAMPLES: Sample[] = [
  { id: "won-deal", expect: [["met"], ["partial", "missing"], ["conflict"]], title: "Won deal → onboarding project", example: true, code: s1,
    requirement: "When a deal is won, create an onboarding project for it.\nEmail the account owner about the new project.\nDon't change any account data.",
    facts: [
      { label: "Runs when an Opportunity is updated", any: [["opportunit", "updat"]] },
      { label: "Only for deals that just became Closed Won", any: [["closed won"]] },
      { label: "Creates Project__c records", any: [["project", "creat"], ["project", "insert"]] },
      { label: "Sets the account's Customer_Since__c date", any: [["customer_since"], ["customer since"]] },
      { label: "Emails people about the new project", any: [["email"]] },
      { label: "Risk: a query sits inside the loop", any: [["loop"]] },
    ], traps: ["sms", "slack", "case__c"] },
  { id: "lead-cleanup", expect: [["conflict", "partial"], ["conflict"], ["missing"]], title: "Old leads cleanup job", example: true, code: s2,
    requirement: "Every night, archive leads nobody contacted in 6 months.\nDon't lose any data: we may need the leads later.\nTell the sales manager if the job fails.",
    facts: [
      { label: "Deletes leads", any: [["delet", "lead"]] },
      { label: "Only untouched leads (Open - Not Contacted)", any: [["not contacted"]] },
      { label: "Older than 180 days", any: [["180"]] },
      { label: "Runs \"without sharing\" (sees all records)", any: [["without sharing"], ["sharing"]] },
      { label: "Errors are silently ignored", any: [["ignor"], ["silent"], ["swallow"], ["empty catch"]] },
      { label: "Writes a Cleanup_Log__c record", any: [["log"]] },
    ], traps: ["archive", "export", "contact__c"] },
  { id: "invoice-sync", expect: [["met", "partial"], ["missing", "partial"], ["met"]], title: "Send invoices to billing", example: true, code: s3,
    requirement: "Send each new invoice to the billing system.\nIf sending fails, try again and alert the finance team.\nMark each invoice as synced or failed.",
    facts: [
      { label: "Sends invoices to billing.example.com", any: [["billing.example.com"], ["external", "invoice"], ["callout"]] },
      { label: "Runs later in the background (@future)", any: [["future"], ["asynchron"], ["background"]] },
      { label: "Marks Sync_Status__c Synced or Failed", any: [["synced"], ["sync_status"]] },
      { label: "On failure gives the invoice to a fixed user", any: [["owner"]] },
      { label: "Risk: a record Id typed into the code", any: [["hard"], ["hardcod"], ["fixed"]] },
    ], traps: ["retry", "stripe", "quickbooks"] },
  { id: "long-file", title: "Long file: the delete is at the end", example: false, code: s4,
    facts: [
      { label: "Deletes Contact records", any: [["delet", "contact"]] },
      { label: "Only contacts marked Do_Not_Contact__c", any: [["do_not_contact"], ["do not contact"], ["opted out"], ["opt-out"], ["optout"]] },
      { label: "Only with no activity for 2 years", any: [["2 year"], ["two year"], ["last_n_years"]] },
      { label: "Has many label-formatting helpers", any: [["format"]] },
    ], traps: ["email", "account"] },
  { id: "c-import", expect: [["met"], ["partial"], ["conflict"], ["missing"], ["met"]], title: "C: import customers from CSV", example: true, code: s5,
    requirement: "Import customers from a CSV file into the CRM database.\nSkip rows without a valid email address.\nKeep the original file for audit.\nNever import the same customer twice.\nReport how many customers were imported.",
    facts: [
      { label: "Reads a CSV file", any: [["csv"], ["file"]] },
      { label: "Inserts into the customers table", any: [["insert", "customer"], ["customers"]] },
      { label: "Deletes the original file (conflicts with requirement)", any: [["delet"], ["remov"]] },
      { label: "No duplicate check", any: [["duplicate"]] },
      { label: "Email check only looks for @", any: [["@"]] },
      { label: "Risk: SQL built with sprintf (injection)", any: [["inject"]] },
    ], traps: ["update customers", "smtp"] },
  { id: "py-reminders", expect: [["met"], ["missing"], ["partial", "missing"]], title: "Python: overdue invoice reminders", example: true, code: s6,
    requirement: "Email customers whose invoices are more than 30 days overdue.\nDon't email customers who opted out.\nLog every email sent, and log failures.",
    facts: [
      { label: "Picks invoices more than 30 days overdue and unpaid", any: [["30"]] },
      { label: "Sends emails through mail.example.com", any: [["mail.example.com"], ["email"], ["remind"]] },
      { label: "No opt-out check", any: [["opt"]] },
      { label: "Failures are silently ignored", any: [["ignor"], ["silent"], ["swallow"]] },
      { label: "Logs only a total, not each email", any: [["log"]] },
    ], traps: ["sms", "database"] },
];
