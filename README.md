# Hotel Management Automation Bot

A hotel management automation bot developed using Node.js. This project focuses on simplifying day-to-day hotel operations by reducing manual work and making different tasks easier to manage.

The bot monitors hotel activities and handles tasks such as room allocation, guest requirements, housekeeping, maintenance requests, and booking updates. It follows hotel rules and considers room availability before making decisions.

## Features

- Automatic Room Allocation: Assigns suitable rooms to guests based on availability, room type, and their preferences.
- Guest Requirements: Handles special requests such as wheelchair accessibility, preferred floor levels, and family requirements.
- Housekeeping Management: Identifies rooms that need cleaning and sends housekeeping requests.
- Guest Message Handling: Processes guest messages and responds to common questions and requests.
- Maintenance Requests: Identifies room-related issues and helps arrange maintenance.
- Booking Updates: Keeps track of new bookings, changes, arrivals, and cancellations.
- Room Safety Rules: Takes hotel notices and room restrictions into account when assigning rooms.
- State Persistence: Saves important information so the bot can continue from its previous state after restarting.

## Technologies Used

- JavaScript – Used to develop the main application.
- Node.js – Provides the runtime environment.
- REST API – Used to communicate with the hotel management system.
- JSON – Used for configuration and storing data.
- File System (fs) – Used to manage files, logs, and saved progress.

## Project Structure

```text
Hotel-management-task/
│
├── bot.js           # Main application file
├── config.json      # Hotel configuration
├── bot_state.json   # Stores the bot's current state
├── bot.log          # Activity logs
├── notice.log       # Hotel notice logs
└── README.md        # Project documentation
```

## Getting Started

Follow the steps below to set up and run the project locally.

### 1. Clone the Repository

```bash
git clone https://github.com/sethumadhav-ai/Hotel-management-task.git
```

### 2. Navigate to the Project Folder

```bash
cd Hotel-management-task
```

### 3. Install Node.js

Make sure Node.js version 18 or later is installed on your system.

To check whether Node.js is installed, run:

```bash
node --version
```

### 4. Set Up the API Key

Before running the bot, configure your hotel API key as an environment variable.

For Windows PowerShell:

```powershell
$env:HOTEL_KEY="YOUR_HOTEL_API_KEY"
```

For Linux or macOS:

```bash
export HOTEL_KEY="YOUR_HOTEL_API_KEY"
```

Replace `YOUR_HOTEL_API_KEY` with your actual API key.

### 5. Run the Application

```bash
node bot.js
```

Once started, the bot will connect to the hotel management API and begin handling hotel-related tasks.

## Configuration

The `config.json` file contains settings used by the bot.

For example:

```json
{
  "unusable_rooms": []
}
```

The `unusable_rooms` list can be used to specify rooms that should not be assigned to guests because of maintenance, cleaning, or other restrictions.

## How It Works

1. The bot connects to the hotel management system through the API.
2. It collects information about rooms, bookings, and hotel activities.
3. It checks for new updates and incoming events.
4. It processes guest arrivals, booking changes, and cancellations.
5. It selects suitable rooms based on availability and guest preferences.
6. It handles housekeeping and maintenance-related tasks.
7. It saves its current state and activity logs for future use.

## Project Objective

The purpose of this project is to make hotel operations more organised and efficient through automation. It aims to reduce repetitive manual tasks, handle guest requirements more effectively, and help hotel staff manage daily activities with less effort.

## Author

Sethumadhav

GitHub: https://github.com/sethumadhav-ai

## Future Improvements

- Develop a web dashboard to monitor hotel activities.
- Improve the way guest messages and requests are handled.
- Add reports for room occupancy and housekeeping activities.
- Implement better error tracking and notifications.
- Add more automation features to simplify hotel management.

---

This project was developed using Node.js to explore how automation can make everyday hotel management easier and more efficient.
